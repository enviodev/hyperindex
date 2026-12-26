// A promise that asks for its answer once somebody waits for it, every time somebody
// does. Only made, it costs an object, and no promise. `answer` hears whether who waits
// takes an error too, as `await` does and `then` with one callback doesn't.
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
