/** Exhaust eligibility before filtering; each DB read remains bounded (C-87). */
export const PTI_PAGE_SIZE = 200;
export async function readPtiPages<Row extends { id: string }>(page: (afterId: string | undefined) => Promise<Row[]>): Promise<Row[]> {
  const rows: Row[] = [];
  let afterId: string | undefined;
  for (;;) {
    const next = await page(afterId);
    rows.push(...next);
    if (next.length < PTI_PAGE_SIZE) return rows;
    const lastId = next[next.length - 1]!.id;
    if (lastId === afterId) throw new Error('PTI eligibility pagination did not advance');
    afterId = lastId;
  }
}
