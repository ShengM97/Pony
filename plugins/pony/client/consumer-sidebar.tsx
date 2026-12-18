import { useCallback, useEffect, useState } from "react";
import type { PluginClientContext, PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { BotRecord, PonyUserContext } from "../shared/contracts.js";
import { ponyRpc } from "../shared/rpc.js";
import { EMPTY_OBJECT, usePonyStyles } from "./theme-styles.js";

function BotSidebarRow({
  bot,
  active,
  styles,
  onSelect,
}: {
  bot: BotRecord;
  active: boolean;
  styles: ReturnType<typeof usePonyStyles>;
  onSelect: (bot: BotRecord) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(bot);
  }, [bot, onSelect]);

  return (
    <Pressable
      testID={`pony-sidebar-bot-${bot.slug}`}
      accessibilityRole="button"
      onPress={handlePress}
      style={active ? styles.navRowActive : styles.navRow}
    >
      <ProviderIcon provider={bot.provider} size={15} />
      <Text numberOfLines={1} style={active ? styles.navLabelActive : styles.navLabel}>
        {bot.name}
      </Text>
    </Pressable>
  );
}

/**
 * Middle list of Paseo's left sidebar when Pony Consumer View is active.
 * Top nav rows and bottom account/mode rows are rendered by Paseo's own native `<SidebarRow>`
 * via `addSidebarHeaderItem` and `addSidebarFooterItem` for pixel-identical native styling.
 */
export function createPonyConsumerSidebar(client: PluginClientContext) {
  return function PonyConsumerSidebar({ theme, dismiss }: PluginSidebarViewProps) {
    const styles = usePonyStyles(theme);
    const [user, setUser] = useState<PonyUserContext | null>(null);
    const [bots, setBots] = useState<BotRecord[]>([]);
    const [teamBotCount, setTeamBotCount] = useState(0);
    const [activeSlug, setActiveSlug] = useState("main-assistant");

    useEffect(() => {
      void Promise.all([
        client.rpc(ponyRpc.getSessionContext, EMPTY_OBJECT).catch(() => null),
        client.rpc(ponyRpc.getOverview, EMPTY_OBJECT).catch(() => null),
        client.rpc(ponyRpc.listTeamBots, EMPTY_OBJECT).catch(() => null),
      ]).then(([ctx, ov, team]) => {
        if (ctx) setUser(ctx.user);
        if (ov) setBots(ov.bots);
        if (team) setTeamBotCount(team.bots.length);
        return undefined;
      });
    }, []);

    const handleSelectBot = useCallback(
      (bot: BotRecord) => {
        setActiveSlug(bot.slug);
        if (bot.slug === "main-assistant") {
          client.openScreen({ screenId: "pony-chat" });
        } else {
          client.openScreen({ screenId: "pony", params: { tab: "bots" } });
        }
        dismiss();
      },
      [dismiss],
    );

    const handleOpenTeamBots = useCallback(() => {
      client.openScreen({ screenId: "pony", params: { tab: "bots" } });
      dismiss();
    }, [dismiss]);

    const handleOpenTeamMemory = useCallback(() => {
      client.openScreen({ screenId: "pony", params: { tab: "memory" } });
      dismiss();
    }, [dismiss]);

    return (
      <View style={styles.sidebarWrap}>
        <ScrollView showsVerticalScrollIndicator={false}>
          <View style={styles.sidebarSection}>
            <Text style={styles.sidebarSectionTitle}>助理</Text>
            {bots.length === 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleOpenTeamBots}
                style={styles.navRow}
              >
                <Icon name="Bot" size={15} color={theme.colors.foregroundMuted} />
                <Text style={styles.navLabel}>小马主助理</Text>
              </Pressable>
            ) : (
              bots.map((bot) => (
                <BotSidebarRow
                  key={bot.id}
                  bot={bot}
                  active={activeSlug === bot.slug}
                  styles={styles}
                  onSelect={handleSelectBot}
                />
              ))
            )}
          </View>

          {user?.teamId && (
            <View style={styles.sidebarSection}>
              <Text style={styles.sidebarSectionTitle}>团队 · {user.teamId}</Text>
              <Pressable
                testID="pony-sidebar-team-bots"
                accessibilityRole="button"
                onPress={handleOpenTeamBots}
                style={styles.navRow}
              >
                <Icon name="Users" size={15} color={theme.colors.foregroundMuted} />
                <Text numberOfLines={1} style={styles.navLabel}>
                  团队助理库 ({teamBotCount})
                </Text>
              </Pressable>
              <Pressable
                testID="pony-sidebar-team-memory"
                accessibilityRole="button"
                onPress={handleOpenTeamMemory}
                style={styles.navRow}
              >
                <Icon name="BookOpen" size={15} color={theme.colors.foregroundMuted} />
                <Text numberOfLines={1} style={styles.navLabel}>
                  团队共享记忆
                </Text>
              </Pressable>
            </View>
          )}
        </ScrollView>

        {user && (
          <View style={styles.sidebarUserFooter}>
            <Icon name="User" size={14} color={theme.colors.foregroundMuted} />
            <View style={styles.sidebarUserMeta}>
              <Text numberOfLines={1} style={styles.labelXs}>
                {user.displayName}
              </Text>
              {user.email && (
                <Text numberOfLines={1} style={styles.mutedXs}>
                  {user.email}
                </Text>
              )}
            </View>
          </View>
        )}
      </View>
    );
  };
}
