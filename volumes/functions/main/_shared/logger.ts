type LogPayload = Record<string, unknown>;

function format(message: string, payload?: LogPayload) {
  if (!payload) return message;
  try {
    return `${message} ${JSON.stringify(payload)}`;
  } catch {
    return message;
  }
}

export const Logger = {
  info(message: string, payload?: LogPayload) {
    console.log(format(message, payload));
  },
  warn(message: string, payload?: LogPayload) {
    console.warn(format(message, payload));
  },
  error(message: string, payload?: LogPayload) {
    console.error(format(message, payload));
  },
};
