// Fastest Nested JSON Flattener to Dotted CSV
//
// Reads the single JSON file in the input directory (an array of row
// objects), flattens nested plain objects into dotted column names, and
// writes one CSV table: a header of every column name sorted in
// JavaScript's default string order, then one line per row.
//
// Approach, chosen for speed on inputs up to a few megabytes:
//   * JSON.parse does the decoding natively; a hand-written scanner over
//     the text is slower than the built-in parser for this shape.
//   * One recursive walk per row records leaf cells as flat
//     [columnIndex, cellText] pairs. Column names are interned in a
//     null-prototype object (so keys like "__proto__" or "constructor"
//     behave as ordinary names) that maps each dotted name to a
//     first-seen index.
//   * After the walk, the names are sorted once with the default
//     Array.prototype.sort (UTF-16 code-unit order), giving each
//     first-seen index its final column position.
//   * Rows are then written one of two ways, picked by table shape
//     (measured on the practice example and synthetic log / wide /
//     deep / array / text inputs): dense tables place each row's cells
//     into an array by position and join it with commas (holes join as
//     empty cells), while wide sparse tables — hundreds of columns,
//     a handful of cells per row — sort each row's few pairs by
//     position and emit runs of commas for the gaps, which roughly
//     halves the row-building time there instead of joining a mostly
//     empty array per row.
//   * CSV quoting is decided by one regular-expression test per cell:
//     a field is quoted exactly when it holds a comma, a double quote,
//     a line feed or a carriage return, with inner quotes doubled.
//
// Cell forms: strings as decoded, numbers and booleans in their JSON
// spelling, arrays as compact JSON.stringify text (never flattened),
// null as an empty cell that still names its column, and empty objects
// contributing no column at all.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NEEDS_QUOTES = /[",\n\r]/;

// Escape one CSV field. Most fields need nothing and are returned as-is;
// a field that needs quoting but holds no double quote is just wrapped,
// so the replace pass only runs when a quote is actually present.
function csvField(text) {
  if (!NEEDS_QUOTES.test(text)) return text;
  if (text.indexOf('"') === -1) return '"' + text + '"';
  return '"' + text.replace(/"/g, '""') + '"';
}

// Column interning state, filled during the flattening walk.
const columnIndex = Object.create(null); // dotted name -> first-seen index
const columnNames = []; // first-seen index -> dotted name

function internColumn(name) {
  let idx = columnIndex[name];
  if (idx === undefined) {
    idx = columnNames.length;
    columnIndex[name] = idx;
    columnNames.push(name);
  }
  return idx;
}

// Flatten one object into `pairs` (a flat [index, cell, index, cell, ...]
// array) under the dotted `prefix` ('' at the row's top level). Nested
// plain objects recurse; every other value is a leaf cell. An empty
// object simply adds nothing.
function flattenInto(obj, prefix, pairs) {
  // for-in over a JSON.parse result enumerates exactly its own keys
  // (the prototype's properties are not enumerable), including an own
  // "__proto__" key, and avoids allocating a keys array per object.
  for (const key in obj) {
    const value = obj[key];
    const name = prefix === '' ? key : prefix + '.' + key;
    if (value !== null && typeof value === 'object') {
      if (Array.isArray(value)) {
        pairs.push(internColumn(name), csvField(JSON.stringify(value)));
      } else {
        flattenInto(value, name, pairs);
      }
    } else if (typeof value === 'string') {
      pairs.push(internColumn(name), csvField(value));
    } else if (value === null) {
      pairs.push(internColumn(name), '');
    } else {
      // number or boolean: String() gives the JSON spelling for both
      // (including 1e+21, 1e-7 and -0 -> "0").
      pairs.push(internColumn(name), String(value));
    }
  }
}

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

  const files = readdirSync(inputDir);
  let inputName = files[0];
  for (let i = 0; i < files.length; i++) {
    if (files[i].endsWith('.in')) {
      inputName = files[i];
      break;
    }
  }
  const outputName = inputName.endsWith('.in')
    ? inputName.slice(0, -3) + '.out'
    : inputName + '.out';

  const rows = JSON.parse(readFileSync(join(inputDir, inputName), 'utf8'));

  // Pass 1: flatten every row, interning column names as they appear.
  const rowPairs = new Array(rows.length);
  for (let r = 0; r < rows.length; r++) {
    const pairs = [];
    flattenInto(rows[r], '', pairs);
    rowPairs[r] = pairs;
  }

  // Sort column names in JavaScript's default order and remember where
  // each first-seen index lands in the final table.
  const sortedNames = columnNames.slice().sort();
  const columnCount = sortedNames.length;
  const positionOf = new Array(columnCount);
  for (let i = 0; i < columnCount; i++) {
    positionOf[columnIndex[sortedNames[i]]] = i;
  }

  // Header line: the sorted names, CSV-escaped like any other field.
  const lines = new Array(rows.length + 1);
  const headerCells = new Array(columnCount);
  for (let i = 0; i < columnCount; i++) {
    headerCells[i] = csvField(sortedNames[i]);
  }
  lines[0] = headerCells.join(',');

  // Pass 2: write each row's cells in final column order. Missing and
  // null fields are empty cells either way.
  let totalCells = 0;
  for (let r = 0; r < rows.length; r++) totalCells += rowPairs[r].length;
  const sparse =
    rows.length > 0 && columnCount > 64 && totalCells < rows.length * columnCount;
  // totalCells counts pairs twice (index + cell), so the test above is
  // "average filled cells per row under half the columns".

  if (!sparse) {
    for (let r = 0; r < rows.length; r++) {
      const pairs = rowPairs[r];
      const cells = new Array(columnCount);
      for (let i = 0; i < pairs.length; i += 2) {
        cells[positionOf[pairs[i]]] = pairs[i + 1];
      }
      lines[r + 1] = cells.join(',');
    }
  } else {
    for (let r = 0; r < rows.length; r++) {
      const pairs = rowPairs[r];
      for (let i = 0; i < pairs.length; i += 2) {
        pairs[i] = positionOf[pairs[i]];
      }
      // Insertion sort the flat pairs by position; a sparse row holds
      // few cells, so this beats a general sort's overhead.
      for (let i = 2; i < pairs.length; i += 2) {
        const pos = pairs[i];
        const cell = pairs[i + 1];
        let j = i - 2;
        while (j >= 0 && pairs[j] > pos) {
          pairs[j + 2] = pairs[j];
          pairs[j + 3] = pairs[j + 1];
          j -= 2;
        }
        pairs[j + 2] = pos;
        pairs[j + 3] = cell;
      }
      let line = '';
      let prev = -1;
      for (let i = 0; i < pairs.length; i += 2) {
        const pos = pairs[i];
        // Commas for the empty cells before this one plus the
        // separator; before the first cell there is no separator.
        line += ','.repeat(pos - prev - 1) + (prev === -1 ? '' : ',') + pairs[i + 1];
        prev = pos;
      }
      // Trailing empty cells: one comma each, except that a row with
      // no cells at all still needs columnCount - 1 commas.
      line += ','.repeat(columnCount - 1 - (prev === -1 ? 0 : prev));
      lines[r + 1] = line;
    }
  }

  // Every line, the header's and each row's, ends with one LF; an empty
  // table is therefore a single LF.
  writeFileSync(join(outputDir, outputName), lines.join('\n') + '\n');
}

main();
