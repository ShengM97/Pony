import { useCallback, useMemo, type ReactNode } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type PressableStateCallbackType,
  type TextInputProps,
} from "react-native";

export const EMPTY_OBJECT = {} as const;

export function fontSizes(theme: PluginTheme) {
  return {
    xs: Math.max(10, (theme.fontSize?.sm ?? 12) - 1),
    sm: theme.fontSize?.sm ?? 12,
    base: theme.fontSize?.base ?? 14,
    lg: theme.fontSize?.lg ?? 16,
    xl: theme.fontSize?.xl ?? 18,
    code: theme.fontSize?.code ?? 12,
  };
}

export function usePonyStyles(theme: PluginTheme) {
  return useMemo(() => {
    const fs = fontSizes(theme);
    return StyleSheet.create({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      header: {
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
        gap: 8,
      },
      headerSlim: {
        minHeight: 40,
        paddingHorizontal: 14,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
      },
      segmentedTrack: {
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        padding: 2,
        gap: 2,
      },
      segmentedItem: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 6,
      },
      segmentedItemActive: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 6,
        backgroundColor: theme.colors.surface2,
      },
      ghostBtn: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 7,
      },
      ghostBtnPressed: {
        backgroundColor: theme.colors.surface2,
      },
      scrollContent: { padding: 16, gap: 14 },
      panelContent: { padding: 12, gap: 12 },
      settingsContent: { padding: 16, gap: 18 },
      sectionGap: { gap: 14 },
      listGap: { gap: 8 },
      smallGap: { gap: 6 },
      tinyGap: { gap: 4 },
      row: { flexDirection: "row", gap: 8, alignItems: "center" },
      rowColumn: { flexDirection: "column", gap: 8 },
      rowWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
      rowWrapGap8: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
      rowBetween: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
      },
      rowBetweenWrap: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 8,
      },
      flex1: { flex: 1 },
      flex1Gap2: { flex: 1, gap: 2 },
      minWidth130: { minWidth: 130 },
      dividerTop: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        paddingTop: 10,
        gap: 6,
      },
      dividerTopRow: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        paddingTop: 8,
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
      },
      dividerTopGap8: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        paddingTop: 8,
        gap: 8,
      },
      dividerTopGap4: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        paddingTop: 10,
        gap: 4,
      },
      subBox: {
        gap: 8,
        padding: 10,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
      },
      chatBox: {
        height: 440,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        overflow: "hidden",
      },
      chatFill: { flex: 1 },
      sidebarWrap: { flex: 1, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 4, gap: 12 },
      sidebarSection: { gap: 2 },
      sidebarSectionTitle: {
        color: theme.colors.foregroundMuted,
        fontSize: fs.xs,
        fontWeight: "500",
        paddingHorizontal: 8,
        paddingVertical: 4,
      },
      sidebarUserFooter: {
        marginTop: "auto",
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
      },
      sidebarUserMeta: { flex: 1, minWidth: 0 },
      navRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 32,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
      },
      navRowActive: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 32,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
      },
      navLabel: {
        flexShrink: 1,
        color: theme.colors.foregroundMuted,
        fontSize: fs.base,
        fontWeight: "400",
      },
      navLabelActive: {
        flexShrink: 1,
        color: theme.colors.foreground,
        fontSize: fs.base,
        fontWeight: "500",
      },
      navLabelMuted: { color: theme.colors.foregroundMuted, fontSize: fs.xs },
      card: {
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        padding: 12,
        gap: 8,
      },
      cardCompact: {
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        padding: 10,
        gap: 8,
      },
      emptyBox: {
        padding: 16,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        alignItems: "center",
      },
      errorBox: { padding: 16, gap: 10 },
      titleXl: { color: theme.colors.foreground, fontSize: fs.xl, fontWeight: "700" },
      titleLg: { color: theme.colors.foreground, fontSize: fs.lg, fontWeight: "700" },
      titleBase: { color: theme.colors.foreground, fontSize: fs.base, fontWeight: "700" },
      titleSm: { color: theme.colors.foreground, fontSize: fs.sm, fontWeight: "700" },
      labelSm: { color: theme.colors.foreground, fontSize: fs.sm, fontWeight: "600" },
      labelSmFlex: { color: theme.colors.foreground, fontSize: fs.sm, fontWeight: "600", flex: 1 },
      bodySm: { color: theme.colors.foreground, fontSize: fs.sm },
      bodyXs: { color: theme.colors.foreground, fontSize: fs.xs },
      labelXs: { color: theme.colors.foreground, fontSize: fs.xs, fontWeight: "600" },
      mutedXs: { color: theme.colors.foregroundMuted, fontSize: fs.xs },
      mutedXsBold: { color: theme.colors.foregroundMuted, fontSize: fs.xs, fontWeight: "700" },
      mutedSm: { color: theme.colors.foregroundMuted, fontSize: fs.sm },
      warnXs: { color: theme.colors.statusWarning, fontSize: fs.xs },
      dangerBase: { color: theme.colors.statusDanger, fontSize: fs.base },
      badgeBase: {
        borderRadius: 6,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderWidth: 1,
        borderColor: theme.colors.border,
        alignSelf: "flex-start",
      },
      badgeNeutral: { backgroundColor: theme.colors.surface1 },
      badgeAccent: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border },
      badgeSuccess: { backgroundColor: theme.colors.statusSuccess, borderColor: "transparent" },
      badgeWarning: { backgroundColor: theme.colors.statusWarning, borderColor: "transparent" },
      badgeDanger: { backgroundColor: theme.colors.statusDanger, borderColor: "transparent" },
      badgeTextNeutral: { color: theme.colors.foregroundMuted, fontSize: fs.xs, fontWeight: "500" },
      badgeTextAccent: { color: theme.colors.foreground, fontSize: fs.xs, fontWeight: "500" },
      badgeTextWhite: { color: "#ffffff", fontSize: fs.xs, fontWeight: "600" },
      badgeTextDark: { color: "#111111", fontSize: fs.xs, fontWeight: "600" },
      btnBase: {
        borderRadius: 8,
        paddingHorizontal: 11,
        paddingVertical: 6,
        alignSelf: "flex-start",
      },
      btnPrimary: { backgroundColor: theme.colors.accent },
      btnSecondary: {
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
      },
      btnDanger: { backgroundColor: theme.colors.statusDanger },
      btnDisabled: { opacity: 0.45 },
      btnPressed: { opacity: 0.8 },
      btnTextPrimary: { color: theme.colors.accentForeground, fontSize: fs.sm, fontWeight: "600" },
      btnTextSecondary: { color: theme.colors.foreground, fontSize: fs.sm, fontWeight: "500" },
      btnTextDanger: { color: "#ffffff", fontSize: fs.sm, fontWeight: "600" },
      chipBase: {
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 5,
      },
      chipActive: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border },
      chipInactive: { backgroundColor: "transparent", borderColor: "transparent" },
      chipTextActive: { color: theme.colors.foreground, fontSize: fs.sm, fontWeight: "600" },
      chipTextInactive: { color: theme.colors.foregroundMuted, fontSize: fs.sm, fontWeight: "500" },
      inputBase: {
        backgroundColor: theme.colors.surface0,
        color: theme.colors.foreground,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        fontSize: fs.sm,
      },
      inputH48: { minHeight: 48, textAlignVertical: "top" },
      inputH56: { minHeight: 56, textAlignVertical: "top" },
      inputH60: { minHeight: 60, textAlignVertical: "top" },
      inputH64: { minHeight: 64, textAlignVertical: "top" },
      inputH80: { minHeight: 80, textAlignVertical: "top" },
      inputH110: { minHeight: 110, textAlignVertical: "top" },
      inputH130: { minHeight: 130, textAlignVertical: "top" },
    });
  }, [theme]);
}

export type PonyStyles = ReturnType<typeof usePonyStyles>;

export function Card({
  theme,
  children,
  compact = false,
}: {
  theme: PluginTheme;
  children: ReactNode;
  compact?: boolean;
}) {
  const styles = usePonyStyles(theme);
  return <View style={compact ? styles.cardCompact : styles.card}>{children}</View>;
}

export function Badge({
  theme,
  label,
  tone = "neutral",
}: {
  theme: PluginTheme;
  label: string;
  tone?: "neutral" | "accent" | "success" | "warning" | "danger";
}) {
  const styles = usePonyStyles(theme);
  const bgStyle = useMemo(() => {
    if (tone === "accent") return [styles.badgeBase, styles.badgeAccent];
    if (tone === "success") return [styles.badgeBase, styles.badgeSuccess];
    if (tone === "warning") return [styles.badgeBase, styles.badgeWarning];
    if (tone === "danger") return [styles.badgeBase, styles.badgeDanger];
    return [styles.badgeBase, styles.badgeNeutral];
  }, [styles, tone]);

  const textStyle = useMemo(() => {
    if (tone === "accent") return styles.badgeTextAccent;
    if (tone === "success" || tone === "danger") return styles.badgeTextWhite;
    if (tone === "warning") return styles.badgeTextDark;
    return styles.badgeTextNeutral;
  }, [styles, tone]);

  return (
    <View style={bgStyle}>
      <Text style={textStyle}>{label}</Text>
    </View>
  );
}

export function ActionButton({
  theme,
  label,
  onPress,
  variant = "secondary",
  disabled = false,
  testID,
}: {
  theme: PluginTheme;
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  testID?: string;
}) {
  const styles = usePonyStyles(theme);
  const variantStyle = useMemo(() => {
    if (variant === "primary") return styles.btnPrimary;
    if (variant === "danger") return styles.btnDanger;
    return styles.btnSecondary;
  }, [styles, variant]);

  const textStyle = useMemo(() => {
    if (variant === "primary") return styles.btnTextPrimary;
    if (variant === "danger") return styles.btnTextDanger;
    return styles.btnTextSecondary;
  }, [styles, variant]);

  const resolveStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      styles.btnBase,
      variantStyle,
      disabled ? styles.btnDisabled : null,
      pressed && !disabled ? styles.btnPressed : null,
    ],
    [disabled, styles, variantStyle],
  );

  return (
    <Pressable testID={testID} disabled={disabled} onPress={onPress} style={resolveStyle}>
      <Text style={textStyle}>{label}</Text>
    </Pressable>
  );
}

export function Chip<T extends string = string>({
  theme,
  label,
  active,
  value,
  onSelect,
  onPress,
  testID,
}: {
  theme: PluginTheme;
  label: string;
  active: boolean;
  value?: T;
  onSelect?: (value: T) => void;
  onPress?: () => void;
  testID?: string;
}) {
  const styles = usePonyStyles(theme);
  const containerStyle = useMemo(
    () => [styles.chipBase, active ? styles.chipActive : styles.chipInactive],
    [active, styles],
  );
  const handlePress = useCallback(() => {
    if (onSelect && value !== undefined) {
      onSelect(value);
      return;
    }
    onPress?.();
  }, [onPress, onSelect, value]);

  return (
    <Pressable testID={testID} onPress={handlePress} style={containerStyle}>
      <Text style={active ? styles.chipTextActive : styles.chipTextInactive}>{label}</Text>
    </Pressable>
  );
}

export function InputField({
  theme,
  multiline = false,
  heightPreset,
  flex = false,
  minWidth130 = false,
  ...rest
}: Omit<TextInputProps, "style"> & {
  theme: PluginTheme;
  heightPreset?: 48 | 56 | 60 | 64 | 80 | 110 | 130;
  flex?: boolean;
  minWidth130?: boolean;
}) {
  const styles = usePonyStyles(theme);
  const inputStyle = useMemo(() => {
    const heightMap = {
      48: styles.inputH48,
      56: styles.inputH56,
      60: styles.inputH60,
      64: styles.inputH64,
      80: styles.inputH80,
      110: styles.inputH110,
      130: styles.inputH130,
    } as const;
    return [
      styles.inputBase,
      flex ? styles.flex1 : null,
      minWidth130 ? styles.minWidth130 : null,
      heightPreset ? heightMap[heightPreset] : null,
    ];
  }, [flex, heightPreset, minWidth130, styles]);

  return (
    <TextInput
      placeholderTextColor={theme.colors.foregroundMuted}
      multiline={multiline}
      {...rest}
      style={inputStyle}
    />
  );
}

export function EmptyState({ theme, message }: { theme: PluginTheme; message: string }) {
  const styles = usePonyStyles(theme);
  return (
    <View style={styles.emptyBox}>
      <Text style={styles.mutedSm}>{message}</Text>
    </View>
  );
}
