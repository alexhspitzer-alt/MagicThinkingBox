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
  generate: (instructions: string, input: string, maxTokens: number, choices?: readonly string[]) => Promise<string>;
};

const questions = {
  people: 'Who is in this moment?',
  place: 'Where does this moment take place?',
  action: 'What does someone do in this moment?',
  consequence: 'What changes immediately afterward?',
};

const unknown = /^(?:unknown|ready|i (?:do not|don't|cannot|can't) (?:know|remember))[.!?\s]*$/i;
const encoder = new TextEncoder();
const shortText = (reply: string, limit: number) =>
  encoder.encode(reply).length <= limit && /\p{L}/u.test(reply) && !unknown.test(reply);

export async function runSceneInquiry({ contextLimit, recall, record, generate }: InquiryHost) {
  const preference = await recall();
  async function ask(label: string, prompt: string, retry: string, input: string, tokens: number,
    valid: (reply: string) => boolean, choices?: readonly string[]) {
    for (const instructions of [prompt, retry]) {
      const reply = (await generate(instructions, input, tokens, choices)).trim().replace(/\s+/g, ' ');
      if (valid(reply)) return reply;
      await record({ phase: 'Decision', detail: `Unusable ${label} reply.`, result: reply });
    }
    throw new Error(`The model could not provide a usable ${label} after two attempts.`);
  }

  const title = await ask('movie title', 'Name one movie you remember well. Title only.',
    'Write only the name of one movie.', preference, 40, reply => shortText(reply, 100));
  const moment = await ask('scene', 'Name one specific moment from this movie in a short phrase.',
    'Write a short phrase naming one moment from this movie.', `Movie: ${title}`, 65,
    reply => shortText(reply, 175));
  let memory = await record({ phase: 'Goal', detail: `Describe ${moment} in the movie ${title}.` });

  function context(maxTokens: number) {
    const head = `Primary goal: ${memory.goal}\n`;
    const notes = memory.findings.map(({ question, answer }) => `${question} ${answer}`).join('\n');
    const budget = Math.max(0, contextLimit - maxTokens - 340 - encoder.encode(head).length);
    return head + new TextDecoder().decode(encoder.encode(notes).slice(0, budget), { stream: true });
  }

  const remaining = Object.keys(questions) as (keyof typeof questions)[];
  for (let step = 0; step < 2; step++) {
    const subgoal = await ask('subgoal', 'Choose what would help describe this scene.',
      'Pick one remaining topic.', context(32), 32,
      reply => remaining.some(choice => choice === reply), remaining) as keyof typeof questions;
    remaining.splice(remaining.indexOf(subgoal), 1);
    const question = questions[subgoal];
    await record({ phase: 'Question', detail: question });
    const input = `${context(85)}\n${question}`;
    const answer = await ask('finding', 'Answer the question in one short sentence about this scene.',
      'Give one specific detail that answers the question.', input, 85, reply => shortText(reply, 220));
    memory = await record({ phase: 'Finding', detail: question, result: answer });
  }
  const description = await generate(
    'Write a short paragraph describing the chosen scene. Use both saved details and omit uncertain information.',
    context(180), 180,
  );
  await record({ phase: 'Description', detail: memory.goal, result: description });
}
