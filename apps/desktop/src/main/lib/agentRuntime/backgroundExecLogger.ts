const backgroundExecLogger = {
  error: (...params: Array<unknown>) => console.error(...params),
  warn: (...params: Array<unknown>) => console.warn(...params),
  info: (...params: Array<unknown>) => console.info(...params),
};

export default backgroundExecLogger;
