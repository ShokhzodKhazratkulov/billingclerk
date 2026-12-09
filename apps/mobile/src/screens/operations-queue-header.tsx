import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import {
  FieldAction,
  FieldAlert,
  FieldPressable,
  ScreenIdentityHeader,
  mobileRadius,
  mobileTypography,
  triggerFieldHaptic,
  type MobilePalette,
} from '@/design';
import {
  FILTERS,
  queueFilterAccessibilityLabel,
  queueMetaLine,
  type LoadFilter,
} from './operations-queue-contract';

export { FILTERS, type LoadFilter };

export function QueueHeader({
  accessibilityLayout,
  counts,
  error,
  filter,
  isSearching,
  onCreate,
  onFilter,
  onQuery,
  organizationName,
  profileRole,
  query,
  queue,
  title,
  visibleCount,
}: {
  accessibilityLayout: boolean;
  counts: Record<LoadFilter, number>;
  error: unknown;
  filter: LoadFilter;
  isSearching?: boolean;
  onCreate?: () => void;
  onFilter: (filter: LoadFilter) => void;
  onQuery: (query: string) => void;
  organizationName: string;
  profileRole: string;
  query: string;
  queue: MobilePalette;
  title: string;
  visibleCount: number;
}) {
  return (
    <View style={styles.header}>
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        alignTop
        eyebrow={organizationName}
        subtitle={queueMetaLine(profileRole, visibleCount, Boolean(isSearching))}
        title={title}
      />

      {onCreate ? <FieldAction label="New load" onPress={onCreate} /> : null}

      {error ? (
        <FieldAlert
          detail="Showing the last available queue. Pull to retry."
          title="Live data unavailable"
        />
      ) : null}

      <View
        style={[
          styles.search,
          { backgroundColor: queue.surface, borderColor: queue.line },
        ]}>
        <SymbolView name="magnifyingglass" tintColor={queue.muted} size={18} />
        <TextInput
          accessibilityLabel="Search loads"
          onChangeText={onQuery}
          placeholder={
            profileRole === 'driver'
              ? 'Load, VIN, city, or customer'
              : 'Load, VIN, city, customer, or driver'
          }
          placeholderTextColor={queue.faint}
          returnKeyType="search"
          style={[styles.searchInput, { color: queue.ink }]}
          value={query}
        />
        {query.length > 0 ? (
          <Pressable
            accessibilityLabel="Clear search"
            accessibilityRole="button"
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            onPress={() => {
              void triggerFieldHaptic('selection');
              onQuery('');
            }}
            style={styles.clearButton}>
            <SymbolView name="xmark.circle.fill" tintColor={queue.muted} size={18} />
          </Pressable>
        ) : null}
      </View>

      {/* Filter chips — `control` radius, no count inside (the total sits in
          the header meta above, spec §2). Selection alone carries state. */}
      <ScrollView
        accessibilityRole="tablist"
        contentContainerStyle={styles.filters}
        horizontal
        showsHorizontalScrollIndicator={false}>
        {FILTERS.map((value) => {
          const selected = value === filter;
          return (
            <FieldPressable
              accessibilityLabel={queueFilterAccessibilityLabel(value, counts[value])}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              key={value}
              onPress={() => {
                void triggerFieldHaptic('selection');
                onFilter(value);
              }}
              restColor={selected ? queue.selectedChip : queue.surfaceMuted}
              style={[
                styles.filter,
                selected ? null : { borderWidth: 1, borderColor: queue.line },
              ]}>
              <Text
                maxFontSizeMultiplier={1.6}
                style={[
                  styles.filterLabel,
                  { color: selected ? queue.onSelectedChip : queue.ink },
                ]}>
                {value}
              </Text>
            </FieldPressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export function QueueEmptyState({
  filter,
  hasQuery,
  hasSearched,
  isSearching,
  queue,
}: {
  filter: LoadFilter;
  hasQuery: boolean;
  hasSearched?: boolean;
  isSearching?: boolean;
  queue: MobilePalette;
}) {
  const emptyTitle = isSearching
    ? 'Searching…'
    : hasQuery
      ? 'No matching loads'
      : `No ${filter.toLowerCase()} loads`;
  const emptyBody = isSearching
    ? 'Searching the archive…'
    : hasQuery
      ? hasSearched
        ? 'No matching loads found in active scope or historical archive.'
        : 'Try a load number, VIN, customer, driver, or city.'
      : 'Nothing in this queue.';

  return (
    <View style={[styles.empty, { borderColor: queue.line }]}>
      <SymbolView
        name={hasQuery ? 'magnifyingglass' : 'checkmark.circle'}
        tintColor={hasQuery ? queue.muted : queue.success}
        size={30}
      />
      <Text maxFontSizeMultiplier={1.6} style={[styles.emptyTitle, { color: queue.ink }]}>
        {emptyTitle}
      </Text>
      <Text maxFontSizeMultiplier={1.8} style={[styles.emptyBody, { color: queue.muted }]}>
        {emptyBody}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { gap: 14, paddingBottom: 16 },
  search: {
    minHeight: 48,
    borderRadius: mobileRadius.control,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 10,
  },
  searchInput: { flex: 1, minHeight: 48, ...mobileTypography.body },
  clearButton: { padding: 4, alignItems: 'center', justifyContent: 'center' },
  filters: { gap: 8, paddingRight: 18 },
  filter: {
    minHeight: 40,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
  },
  filterLabel: { ...mobileTypography.label },
  empty: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 52,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { ...mobileTypography.cardTitle },
  emptyBody: { maxWidth: 300, textAlign: 'center', ...mobileTypography.meta },
});
