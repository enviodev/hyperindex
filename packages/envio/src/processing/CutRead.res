// What a run ahead that stops at a read gets for it: nothing, so the run ends there. A
// handler may keep the promise for other runs though, such as in a map of what it read
// before, and to those it answers: it reads for them once they wait for it.
//
// Only made, it costs an object, and no promise.
%%raw(`
const prototype = Object.create(Promise.prototype, {
  then: {
    value(onAnswer, onError) {
      return this.answer(this.read).then(onAnswer, onError);
    },
  },
});
`)

let make: (
  ~read: 'run => promise<'a>,
  ~answer: ('run => promise<'a>) => promise<'a>,
) => promise<'a> = %raw(`(read, answer) => {
  const cut = Object.create(prototype);
  cut.read = read;
  cut.answer = answer;
  return cut;
}`)

let is: promise<'a> => bool = %raw(`(call) => call.answer !== undefined`)
