export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(value, status = 200, headers = {}) {
  return Response.json(value, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });
}

export async function readJson(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, '入力内容を確認してください。');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let input = '', length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 256 * 1024) {
        await reader.cancel();
        throw new HttpError(413, '入力内容が大きすぎます。');
      }
      input += decoder.decode(value, { stream: true });
    }
    const data = JSON.parse(input + decoder.decode());
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error();
    return data;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, '入力内容を確認してください。');
  }
}
