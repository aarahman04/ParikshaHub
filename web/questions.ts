// The 150 practice questions behind every answer sheet. The sample key puts question i's right answer at
// options[(i + shift - 1) % 4], so each shift sees the same questions with the options in a different order.
export type Question = { topic: string; question: string; options: string[]; answer: number }
const letters = ['A', 'B', 'C', 'D']

// Optional drop-in: web/question-bank.json, 150 items shaped like Question. It is used only if every item is valid.
const dropIn = Object.values(import.meta.glob('./question-bank.json', { eager: true, import: 'default' }))[0]
function valid(items: unknown): items is Question[] {
  return Array.isArray(items) && items.length === 150 && items.every(item => item && typeof item.question === 'string' && item.question.trim() &&
    typeof item.topic === 'string' && Array.isArray(item.options) && item.options.length === 4 &&
    item.options.every((option: unknown) => typeof option === 'string' && option.trim()) && new Set(item.options).size === 4 &&
    Number.isInteger(item.answer) && item.answer >= 0 && item.answer < 4)
}

/** Generated aptitude questions whose answers are computed, so the bank is right by construction. */
function generated(): Question[] {
  let seed = 20261206
  const next = (max: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max }
  return Array.from({ length: 150 }, (_, i) => {
    let topic: string, question: string, answer: number
    switch (i % 5) {
      case 0: { const a = 120 + next(800), b = 45 + next(400); topic = 'Arithmetic'; question = `What is ${a} + ${b}?`; answer = a + b; break }
      case 1: { const a = 12 + next(40), b = 6 + next(20); topic = 'Arithmetic'; question = `What is ${a} × ${b}?`; answer = a * b; break }
      case 2: { const p = [5, 10, 15, 20, 25, 40, 50][next(7)], n = 20 * (3 + next(40)); topic = 'Percentages'; question = `What is ${p}% of ${n}?`; answer = p * n / 100; break }
      case 3: { const x = 3 + next(30), d = 2 + next(12); topic = 'Number series'; question = `Which number comes next: ${x}, ${x + d}, ${x + 2 * d}, ${x + 3 * d}, ?`; answer = x + 4 * d; break }
      default: { const t = 2 + next(6), v = 10 * (4 + next(8)); topic = 'Speed and distance'; question = `A bus covers ${v * t} km in ${t} hours at a steady speed. What is its speed in km/h?`; answer = v }
    }
    const step = Math.max(1, Math.round(answer * 0.1))
    return { topic, question, answer: 0, options: [answer, answer - step, answer + step, answer + 2 * step].map(String) }
  })
}

export const bank: Question[] = valid(dropIn) ? dropIn : generated()

/** Question i (0-based) as printed in a shift's paper: the right option sits where the sample key expects it. */
export function printed(index: number, shift: number) {
  const item = bank[index]
  const right = item.options[item.answer]
  const others = item.options.filter((_, i) => i !== item.answer)
  const slot = (index + shift - 1) % 4
  const options = [...others.slice(0, slot), right, ...others.slice(slot)]
  return { ...item, options, letter: letters[slot] }
}
