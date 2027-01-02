"use strict";
const fs = require("fs");

// Counts words.
class Counter extends Map {
  #total = 0;
  static of(text) {
    const counter = new Counter();
    for (const word of text.split(/\s+/u)) counter.add(word);
    return counter;
  }
  add(word) {
    this.set(word, (this.get(word) ?? 0) + 1);
    this.#total++;
  }
}

/* Old
   style. */
module.exports.run = function (file) {
  var text = fs.readFileSync(file, 'utf8');
  return `words: ${Counter.of(text).size}
    and ${1e3} more`;
};

const options = {
  depth: 3,
  "quoted key": true,
  visit(node) { return node === null || undefined; },
  leave: (node) => { delete node.parent; },
};

const view = <App name="x" on={true}>text</App>;

suite("Counter", function () {
  test.only("counts", () => {
    outer: while (true) break outer;
  });
});
