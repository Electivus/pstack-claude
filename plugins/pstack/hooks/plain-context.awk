{ sheet_add($0) }

END {
  lines = checked_lines()
  if (lines == "") exit
  if (!off) print ""
  emit("session-start-" runtime "-sheet.md")
  printf "%s", lines
}

function checked_lines(    roles, panel, n, i, lines) {
  sheet_problems()
  n = sheet_roles(roles, panel)
  for (i = 1; i <= n; i++) if (SHEET_OK[roles[i]]) lines = lines roles[i] ": " VALUE[roles[i]] "\n"
  if (SHEET_EFFORT_OK) lines = lines "default effort: " VALUE["default effort"] "\n"
  return lines
}

function emit(name,    file, line) {
  file = ENVIRON["PSTACK_HOOKS"] "/" name
  while ((getline line < file) > 0) print line
  close(file)
}
