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
    'In one short sentence, name a book or movie you know and a specific scene from it. Example: The first glimpse of the brachiosaurus in the movie Jurassic Park.',
    preference,
    90,
  );
  const scene = selection.trim().replace(/\s+/g, ' ');
  if (scene.length < 12 || scene.length > 400 || !/\p{L}/u.test(scene)) {
    throw new Error('The scene choice was too short or too long. Choose a book or movie and one scene in a short sentence.');
  }
  let memory = await record({ phase: 'Goal', detail: `Describe this scene: ${scene}` });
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
    const focus = memory.findings.length === 0 ? 'who is in the scene' : 'what happens in the scene';
    const instructions = canFinish
      ? 'Ask one question about a missing detail. If the findings are enough to describe the scene, reply READY.'
      : `Write one short question about ${focus}. End your question with ?.`;
    const reply = await think(instructions, 70);
    const ready = normalize(reply) === 'ready';
    if (canFinish && ready) {
      await record({ phase: 'Decision', detail: 'The model has enough information to describe the scene.' });
      completedEarly = true;
      break;
    }
    const question = reply.trim().replace(/^question:\s*/i, '').split(/\r?\n/, 1)[0];
    const key = normalize(question);
    if (ready || !key || !question.endsWith('?') || question.length > 150 || asked.has(key)) {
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
