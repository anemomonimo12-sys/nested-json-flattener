# Nested JSON Flattener to Dotted CSV

Flattens a JSON array of objects into one CSV table: nested plain objects
become dotted column names (`user.name`, `a.b.c`), every other value
(string, number, boolean, null, array) is one cell, columns are sorted in
JavaScript's default string order, and fields are quoted only when they
hold a comma, a double quote, a line feed or a carriage return.

## Run

```sh
node main.ts
```

Each run reads the single `<id>.in` file in the input directory
(`$MAKEFUN_INPUT_DIR`, default `/input`) and writes `<id>.out` to the
output directory (`$MAKEFUN_OUTPUT_DIR`, default `/output`). Node.js 22+
standard library only, no dependencies.

## Approach

Speed comes from letting the runtime do the heavy lifting and avoiding
per-cell overhead:

- `JSON.parse` decodes the input natively; a hand-written scanner is
  slower for this shape.
- One recursive walk per row records leaf cells as flat
  `[columnIndex, cellText]` pairs. Dotted column names are interned in a
  null-prototype object, so keys like `__proto__` or `constructor` are
  ordinary names, and a dotted key (`"a.b"`) lands in the same column as
  the nested path `a` → `b`.
- Arrays are written as compact `JSON.stringify` text, null is an empty
  cell that still names its column, and empty objects name no column.
- Column names are sorted once with the default `sort()` (UTF-16
  code-unit order). Dense tables then place cells into an array by final
  position and join; wide sparse tables (hundreds of columns, few cells
  per row) instead sort each row's pairs and emit comma runs for the
  gaps, which roughly halves row-building time on the practice example.
- CSV quoting is one regex test per cell; the quote-doubling replace
  only runs when a double quote is actually present.
