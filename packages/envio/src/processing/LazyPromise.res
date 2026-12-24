// A promise that asks for its answer once somebody waits for it, every time somebody
// does. Only made, it costs an object, and no promise.
%%raw(`
const prototype = Object.create(Promise.prototype, {
  then: {
    value(onAnswer, onError) {
      return this.answer(this.ask).then(onAnswer, onError);
    },
  },
});
`)

let make: (~ask: 'ask, ~answer: 'ask => promise<'a>) => promise<'a> = %raw(`(ask, answer) => {
  const lazy = Object.create(prototype);
  lazy.ask = ask;
  lazy.answer = answer;
  return lazy;
}`)

let is: promise<'a> => bool = %raw(`(call) => call.answer !== undefined`)
