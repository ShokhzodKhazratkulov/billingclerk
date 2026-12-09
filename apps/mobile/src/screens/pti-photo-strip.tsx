import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { FieldPressable, mobileRadius, mobileTypography, useMobilePalette } from '@/design';
import type { PtiQueuedPhoto } from '@/pti/pti-store';

export function PtiPhotoStrip({ photos, onRemove, onPrepare }: {
  photos: readonly PtiQueuedPhoto[];
  onRemove: (id: string) => Promise<void>;
  onPrepare: (photo: PtiQueuedPhoto) => Promise<void>;
}) {
  const palette = useMobilePalette();
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (photos.length === 0) return null;
  const remove = async (id: string) => {
    if (removing) return;
    setRemoving(id);
    setError(null);
    try { await onRemove(id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not remove the photo.'); }
    finally { setRemoving(null); }
  };
  const prepare = async (photo: PtiQueuedPhoto) => {
    if (removing) return;
    setRemoving(photo.id);
    setError(null);
    try { await onPrepare(photo); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not fix this photo. The original is still saved; try again or replace it.'); }
    finally { setRemoving(null); }
  };
  return (
    <View>
      <ScrollView horizontal contentContainerStyle={styles.photos}>
        {photos.map((photo, index) => (
          <View key={photo.id} style={styles.photo}>
            <Image accessibilityLabel={`Defect photo ${index + 1}`} accessible contentFit="contain"
              source={{ uri: photo.localUri }} style={[styles.image, { backgroundColor: palette.surfaceMuted }]} />
            {photo.status === 'failed' ? (
              <FieldPressable accessibilityRole="button" accessibilityLabel={`Fix defect photo ${index + 1}`}
                accessibilityState={{ disabled: removing !== null }} disabled={removing !== null}
                onPress={() => void prepare(photo)} style={styles.remove}>
                <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.label, { color: palette.ink }]}>Fix photo</Text>
              </FieldPressable>
            ) : null}
            <FieldPressable accessibilityRole="button" accessibilityLabel={`Remove defect photo ${index + 1}`}
              accessibilityState={{ disabled: removing !== null }} disabled={removing !== null}
              onPress={() => void remove(photo.id)} style={styles.remove}>
              <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.label, { color: palette.ink }]}>
                {removing === photo.id ? 'Working…' : 'Remove'}
              </Text>
            </FieldPressable>
          </View>
        ))}
      </ScrollView>
      {error ? <Text accessibilityRole="alert" style={[mobileTypography.label, { color: palette.dangerInk }]}>{error}</Text> : null}
    </View>
  );
}
const styles = StyleSheet.create({
  photos: { gap: 12 },
  photo: { width: 96 },
  image: { width: 96, height: 96, borderRadius: mobileRadius.control },
  remove: { minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingVertical: 6 },
});
