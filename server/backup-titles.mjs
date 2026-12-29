// Only catalog display fields in an exported copy. Never repair an incoming
// archive or change notes, user-defined titles, IDs or catalog rows.
function title(value) {
  // v2 counts UTF-16 code units. Avoid cutting a surrogate pair at the limit.
  const bounded = value
    .slice(0, 1000)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ')
    .toWellFormed();
  return bounded.trim() ? bounded : '';
}

export function backupSubject(row) {
  const name_cn = title(row.name_cn);
  const name = title(row.name) || name_cn || '作品 #' + row.bangumi_id;
  return { ...row, name, name_cn };
}
