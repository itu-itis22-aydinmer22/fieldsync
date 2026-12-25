import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

export const color = {
  page: '#F3F1EC', card: '#FFFFFF', ink: '#1D2A26', muted: '#5E6B66', line: '#DAD7CE',
  brand: '#17594A', brandSoft: '#DCEBE5', warn: '#8A4B08', warnSoft: '#FBEBD3', danger: '#A3301F',
};

export function Button({ label, onPress, quiet, disabled }: { label: string; onPress: () => void; quiet?: boolean; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.button, quiet && s.quiet, (pressed || disabled) && { opacity: 0.6 }]}>
      <Text style={[s.buttonText, quiet && { color: color.brand }]}>{label}</Text>
    </Pressable>
  );
}

export function Tag({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'brand' | 'warn' }) {
  const look = { plain: ['#ECEAE3', color.muted], brand: [color.brandSoft, color.brand], warn: [color.warnSoft, color.warn] }[tone];
  return <Text style={[s.tag, { backgroundColor: look[0], color: look[1] }]}>{children}</Text>;
}

const s = StyleSheet.create({
  button: { backgroundColor: color.brand, borderRadius: 10, minHeight: 48, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' },
  quiet: { backgroundColor: 'transparent', borderWidth: 1, borderColor: color.brand },
  buttonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
  tag: { fontSize: 13, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, overflow: 'hidden' },
});
