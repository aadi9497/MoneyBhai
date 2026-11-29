# Real-world statement layouts (synthetic content)

Hand-written files that copy the **structure** of common bank and card exports
(column order, headers, delimiters, date and amount conventions, metadata and
total lines). Every name, merchant, number and amount is invented.

`expected.json` lists, per file, the expected column roles, amount layout, the
decisions that must be confirmed by the user, row count and money in/out in
minor units. Totals were computed independently of the importer.
`tests/statement-layouts.test.ts` imports every file **without saved mappings**.
