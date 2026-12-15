---
"ekklesia-backend": patch
---

Compiled-ballot import now keeps `ratingRange`, `minSelections` and `maxSelections` on each imported question. Before, an imported multi-choice question lost its selection bounds and an imported likert question lost its rating grid.
