import 'server-only';

export const PPT_TEMPLATE_IDS = ['candy_purple', 'ink_wash', 'clear_blue'] as const;

export interface PptSkin {
  id: (typeof PPT_TEMPLATE_IDS)[number];
  name: string;
  thumbnail_url: string;
  bg: string;
  accent: string;
  ink: string;
  title: number;
  titleMin: number;
  body: number;
  bodyMin: number;
}

const skin = (
  id: PptSkin['id'],
  name: string,
  bg: string,
  accent: string,
  ink: string,
): PptSkin => ({
  id,
  name,
  thumbnail_url: `/ppt/thumbnails/${id}.svg`,
  bg,
  accent,
  ink,
  title: 28,
  titleMin: 20,
  body: 18,
  bodyMin: 14,
});

export const PPT_TEMPLATES: readonly PptSkin[] = [
  skin('candy_purple', '糖果紫', 'F7F1FF', '7A45D6', '2C2144'),
  skin('ink_wash', '水墨雅致', 'F6F3EE', '4A453E', '1C1916'),
  skin('clear_blue', '清爽蓝', 'F2F7FC', '2C6BED', '173056'),
];

export const listPptTemplates = () =>
  PPT_TEMPLATES.map(({ id, name, thumbnail_url }) => ({ id, name, thumbnail_url }));

export const templateById = (id: string) => PPT_TEMPLATES.find((item) => item.id === id) ?? null;
