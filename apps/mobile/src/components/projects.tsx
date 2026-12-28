import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { projectTree, visibleRows, type ProjectTree } from '../data/projects';
import { useData } from '../data/store';
import { useTexts } from '../i18n/language';
import { useColors } from '../theme/theme';
import { FieldButton, Sheet } from './choose';
import { Field, Input, Txt, type IconName } from './ui';

/** From this many projects on, there is a search field. */
const SEARCH_FROM = 10;

/** Which projects show their sub-projects. Kept until the app is closed, for every sheet. */
let openProjects: ReadonlySet<string> = new Set();

export interface ListOption {
  value: string;
  label: string;
  icon: IconName;
  count?: number;
}

interface ProjectSheetProps {
  readonly title: string;
  /** Lists that are not projects, on top. */
  readonly views: ListOption[];
  readonly tree: ProjectTree;
  readonly counts?: Map<string, number>;
  /** One of the views or `project:<id>`, like the value given to onChoose. */
  readonly value: string;
  readonly visible: boolean;
  readonly onChoose: (value: string) => void;
  readonly onClose: () => void;
}

/** The projects as a tree that opens level by level. */
export function ProjectSheet({ title, visible, onClose, ...props }: ProjectSheetProps) {
  return (
    <Sheet title={title} visible={visible} onClose={onClose}>
      {visible && <Projects onClose={onClose} {...props} />}
    </Sheet>
  );
}

function Projects({ views, tree, counts, value, onChoose, onClose }: Omit<ProjectSheetProps, 'title' | 'visible'>) {
  const { t } = useTexts();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState('');
  // The projects above the chosen one are open.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([...openProjects, ...(tree.parents.get(value.replace(/^project:/, '')) ?? [])]));
  const rows = useMemo(() => visibleRows(tree, open, search), [tree, open, search]);
  const searches = search.trim() !== '';

  const toggle = (id: string) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    openProjects = next;
    setOpen(next);
  };
  const choose = (chosen: string) => {
    onClose();
    onChoose(chosen);
  };

  return (
    <>
      {tree.rows.length >= SEARCH_FROM && (
        <View className="px-5 pb-2">
          <Input accessibilityLabel={t('mobile.searchProjects')} placeholder={t('mobile.searchProjects')} value={search} onChangeText={setSearch} autoCorrect={false} />
        </View>
      )}
      <FlatList
        data={rows}
        keyExtractor={({ project }) => project.id}
        keyboardShouldPersistTaps="handled"
        className="shrink grow-0"
        contentContainerStyle={{ paddingBottom: insets.bottom + 12 }}
        ListHeaderComponent={
          searches ? null : (
            <View className="mb-1 border-b border-line pb-1">
              {views.map((view) => (
                <Pressable
                  key={view.value}
                  accessibilityRole="button"
                  accessibilityState={{ selected: view.value === value }}
                  onPress={() => choose(view.value)}
                  className={`min-h-12 flex-row items-center gap-3 px-5 active:bg-sunk ${view.value === value ? 'bg-sunk' : ''}`}
                >
                  <Ionicons name={view.icon} size={20} color={colors.inkSoft} />
                  <Txt className={`flex-1 ${view.value === value ? 'font-medium' : ''}`}>{view.label}</Txt>
                  <Txt className="text-sm text-ink-soft">{view.count || ''}</Txt>
                </Pressable>
              ))}
            </View>
          )
        }
        ListEmptyComponent={searches ? <Txt className="px-5 py-6 text-ink-soft">{t('mobile.noProjectFound')}</Txt> : null}
        renderItem={({ item: { project, depth, hasChildren, path } }) => {
          const isChosen = value === `project:${project.id}`;
          const isOpen = open.has(project.id);
          return (
            <View className={`flex-row items-center ${isChosen ? 'bg-sunk' : ''}`} style={{ paddingLeft: searches ? 0 : Math.min(depth, 6) * 20 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: isChosen }}
                onPress={() => choose(`project:${project.id}`)}
                className="min-h-12 flex-1 flex-row items-center gap-3 py-1.5 pl-5 active:bg-sunk"
              >
                <View className="w-5 items-center">
                  <View className="h-3 w-3 rounded-full bg-line-strong" style={project.color ? { backgroundColor: project.color } : undefined} />
                </View>
                <View className="flex-1">
                  <Txt numberOfLines={2} className={isChosen ? 'font-medium' : ''}>{project.name}</Txt>
                  {searches && path.length > 0 && <Txt numberOfLines={1} ellipsizeMode="head" className="text-sm text-ink-soft">{path.join(' / ')}</Txt>}
                </View>
                <Txt className="text-sm text-ink-soft">{counts?.get(project.id) ?? ''}</Txt>
              </Pressable>
              {hasChildren && !searches ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: isOpen }}
                  accessibilityLabel={t(isOpen ? 'mobile.closeProject' : 'mobile.openProject', { name: project.name })}
                  onPress={() => toggle(project.id)}
                  className="h-12 w-14 items-center justify-center rounded-full active:bg-sunk"
                >
                  <Ionicons name={isOpen ? 'chevron-up' : 'chevron-down'} size={20} color={colors.ink} />
                </Pressable>
              ) : (
                <View className="w-5" />
              )}
            </View>
          );
        }}
      />
    </>
  );
}

/** The project of a to-do; an empty value is the inbox. */
export function ProjectChoice({ label, value, onChange }: { readonly label: string; readonly value: string; readonly onChange: (projectId: string) => void }) {
  const { t } = useTexts();
  const projects = useData((data) => data.projects);
  const tree = useMemo(() => projectTree(projects), [projects]);
  const [isOpen, setIsOpen] = useState(false);
  const chosen = tree.rows.find(({ project }) => project.id === value);
  const name = chosen ? [...chosen.path, chosen.project.name].join(' / ') : t('sidebar.inbox');
  return (
    <Field label={label}>
      <FieldButton label={`${label}: ${name}`} onPress={() => setIsOpen(true)}>
        {chosen?.project.color && <View className="h-4 w-4 rounded-full" style={{ backgroundColor: chosen.project.color }} />}
        <Txt numberOfLines={1} ellipsizeMode="head" className="shrink">{name}</Txt>
      </FieldButton>
      <ProjectSheet
        title={label}
        views={[{ value: 'inbox', label: t('sidebar.inbox'), icon: 'file-tray-outline' }]}
        tree={tree}
        value={chosen ? `project:${chosen.project.id}` : 'inbox'}
        visible={isOpen}
        onChoose={(next) => onChange(next === 'inbox' ? '' : next.slice('project:'.length))}
        onClose={() => setIsOpen(false)}
      />
    </Field>
  );
}
