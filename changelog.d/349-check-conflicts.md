### Fixed

- `nen canon mirror check` reports a destination that holds a merge conflict as a conflict, naming the line, instead of calling it hand-edited. A marked orphan that holds a conflict is reported as a conflict by `check`, and `generate` refuses it and leaves it in place rather than deleting it. A lone `=======` setext underline stays hand-written (zheref/nen#349).
