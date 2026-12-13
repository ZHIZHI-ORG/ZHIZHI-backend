/** Lossless tables for the complete timeline. No astrology is computed here. */
export function createLuckBundleEncoder() {
  function table<T>() {
    const values: T[] = [];
    const indexes = new Map<string, number>();
    return { values, add(value: T): number {
      const key = JSON.stringify(value);
      const existing = indexes.get(key);
      if (existing !== undefined) return existing;
      indexes.set(key, values.length);
      values.push(value);
      return values.length - 1;
    } };
  }
  const participants = table<Record<string, any>>();
  const relations = table<{ value: Record<string, any>; participants: number[]; source: number | null; targets: number[] }>();
  const days = table<Record<string, any>>();
  return {
    relation(item: Record<string, any>): number {
      const { participants: members, source, targets, ...value } = item;
      return relations.add({ value, participants: members.map(participants.add),
        source: source ? participants.add(source) : null, targets: targets.map(participants.add) });
    },
    day(item: Record<string, any>): [string, string, number] {
      const { id: _id, date, lunar_day, ...value } = item;
      return [date, lunar_day, days.add(value)];
    },
    tables: { relation_dictionary: relations.values, participant_dictionary: participants.values, day_dictionary: days.values },
  };
}
