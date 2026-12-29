// A promise that calls `answer` each time somebody waits for it, and not before. Until then it is a
// plain object, which costs less than a promise. `answer` is told whether whoever waits also
// takes an error, as `await` does and `then` with one callback doesn't.
%%raw(`
const prototype = Object.create(Promise.prototype, {
  then: {
    value(onAnswer, onError) {
      return this.answer(this.ask, onError !== undefined).then(onAnswer, onError);
    },
  },
});
`)

let make: (
  ~ask: 'ask,
  ~answer: ('ask, bool) => promise<'a>,
) => promise<'a> = %raw(`(ask, answer) => {
  const lazy = Object.create(prototype);
  lazy.ask = ask;
  lazy.answer = answer;
  return lazy;
}`)
