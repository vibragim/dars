/**
 * Встроенная проверка «не робот»: браузер подбирает число, с которым хэш задания
 * начинается с нужного количества нулевых битов. Одному человеку это доли секунды,
 * а программе, перебирающей пароли, приходится платить за каждую попытку.
 * Файл общий для браузера и сервера, поэтому только Web Crypto.
 */
const BATCH = 512;

export function leadingZeroBits(bytes: Uint8Array): number {
  let bits = 0;
  for (const byte of bytes) {
    if (byte !== 0) return bits + Math.clz32(byte) - 24;
    bits += 8;
  }
  return bits;
}

const encoder = new TextEncoder();
const digest = async (text: string) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));

/** Ответ на задание: `<задание>.<число>`. null — если передумали (signal). */
export async function solveChallenge(
  challenge: string,
  bits: number,
  signal?: AbortSignal,
): Promise<string | null> {
  for (let from = 0; !signal?.aborted; from += BATCH) {
    const answers = Array.from({ length: BATCH }, (_, i) => `${challenge}.${from + i}`);
    const hashes = await Promise.all(answers.map(digest));
    const found = hashes.findIndex((hash) => leadingZeroBits(hash) >= bits);
    if (found >= 0) return answers[found]!;
    // даём странице перерисоваться
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return null;
}
