# Templates translating their own text

Templates do not translate the fixed text they draw themselves, such as News' empty state ("No headlines yet") or the labels in Room status, Weather and Countdown. That text is English. Dates, numbers and relative times still follow the screen's locale, and everything an author types shows as typed.

## Why this is out of scope

A translation mechanism would need three new decisions that touch the contract and every template: where the strings live (each template, the SDK or the manifest), which locale picks them (the screen's, the org's or the spot's), and whether authors can override them per spot. Each template would then carry and test a string table for each language.

The text in question is a handful of short fallback and label strings. An org that needs other words can put its own copy in the spot. That covers the need without a new layer in the template protocol.

## Prior requests

- #717: "Templates: a way to translate their own copy (News' \"No headlines yet\" and others)"
