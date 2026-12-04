export type SceneEvent = {
  phase: 'Goal' | 'Question' | 'Finding' | 'Decision' | 'Description' | 'Error';
  detail: string;
  result?: string;
};

type SceneMemory = {
  goal: string;
  findings: { question: string; answer: string }[];
};

type InquiryHost = {
  contextLimit: number;
  recall: () => Promise<string>;
  record: (event: SceneEvent) => Promise<SceneMemory>;
  generate: (instructions: string, input: string, maxTokens: number) => Promise<string>;
};

const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export async function runSceneInquiry({ contextLimit, recall, record, generate }: InquiryHost) {
  const preference = await recall();
  const selection = await generate(
    'Choose one popular book or movie and one specific scene you know. Give the title, say Book or Movie, and identify the scene in one short line. Example: Movie | Jurassic Park | The first glimpse of the brachiosaurus.',
    preference,
    90,
  );
  const choice = selection.trim().split(/\r?\n/, 1)[0].split('|').map(part => part.trim());
  const [medium, title, scene] = choice;
  if (choice.length !== 3 || !/^(book|movie)$/i.test(medium) || !title || !scene || selection.length > 240) {
    throw new Error('The model did not return a medium, title, and scene. Try again or choose a larger text model.');
  }
  let memory = await record({ phase: 'Goal', detail: `Describe ${scene} in ${title} (the ${medium.toLowerCase()}).` });
  const encoder = new TextEncoder();
  function think(instructions: string, maxTokens: number, focus = '') {
    const head = `Primary goal: ${memory.goal}\n${focus}\nStanding guidance: ${preference}\nFindings:\n`;
    const budget = contextLimit - maxTokens - 130 - encoder.encode(instructions + head).length;
    const bytesPerFinding = Math.max(0, Math.floor(budget / Math.max(1, memory.findings.length)) - 3);
    const notes = memory.findings.map(({ question, answer }) => {
      const summary = encoder.encode(`${answer} (${question})`);
      return new TextDecoder().decode(summary.slice(0, bytesPerFinding), { stream: true });
    }).filter(Boolean);
    return generate(instructions, head + (notes.length ? notes.join('\n') : 'None yet.'), maxTokens);
  }

  const asked = new Set<string>();
  let completedEarly = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const canFinish = memory.findings.length >= 2;
    const reply = await think(
      'Compare the goal and findings. Ask one short question about a missing detail in this scene. End with ?. If you already know who matters and what happens, reply READY when allowed.',
      70,
      `READY allowed: ${canFinish ? 'yes' : 'no'}`,
    );
    if (canFinish && /^ready[.!]?$/i.test(reply.trim())) {
      await record({ phase: 'Decision', detail: 'The model has enough information to describe the scene.' });
      completedEarly = true;
      break;
    }
    const question = reply.trim().replace(/^question:\s*/i, '').split(/\r?\n/, 1)[0];
    const key = normalize(question);
    if (!key || !question.endsWith('?') || question.length > 150 || asked.has(key)) {
      await record({ phase: 'Decision', detail: 'Skipped an invalid or repeated question.', result: reply });
      continue;
    }
    asked.add(key);
    await record({ phase: 'Question', detail: question });
    const answer = await think(
      'Answer the current question in one short sentence about this scene. Use the findings for continuity. If you cannot remember, reply UNKNOWN.',
      85,
      `Current question: ${question}`,
    );
    memory = await record({ phase: 'Finding', detail: question, result: answer.trim() });
  }
  if (!completedEarly) await record({ phase: 'Decision', detail: 'Reached the five-turn inquiry limit.' });
  if (memory.findings.length < 2) throw new Error('The model collected fewer than two findings. See Scene Inquiry for the recorded steps.');
  const description = await think(
    'Write a short paragraph in your own words describing the chosen scene. Use the findings to keep the characters and events consistent. Stay within this scene and omit uncertain details.',
    200,
  );
  await record({ phase: 'Description', detail: memory.goal, result: description });
}
