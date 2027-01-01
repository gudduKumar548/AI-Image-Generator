// Pictures on the landing page, all made with this app's own styles.
export const prints = [
  { file: "market.jpg", width: 768, height: 1344, ratio: "9:16", style: "cinematic", prompt: "A night market on a steep street, paper lanterns, steam rising from food stalls" },
  { file: "train.jpg", width: 1344, height: 768, ratio: "16:9", style: "anime", prompt: "An old steam train crossing a stone viaduct above a sea of clouds at sunrise" },
  { file: "fox.jpg", width: 864, height: 1152, ratio: "3:4", style: "photo", prompt: "A fox asleep in a field of tall barley, late afternoon light" },
  { file: "kitchen.jpg", width: 1152, height: 864, ratio: "4:3", style: "oil", prompt: "A lighthouse keeper's kitchen during a storm, kettle on the stove, rain on the window" },
  { file: "style-anime.jpg", width: 1024, height: 1024, ratio: "1:1", style: "anime", prompt: "A small wooden boat crossing a still lake at dawn" },
];

// `styles` lists the ones with a sample in /art, named style-<id>.jpg.
export const sameSentence = {
  prompt: "A small wooden boat crossing a still lake at dawn",
  styles: ["none", "photo", "cinematic", "anime", "3d", "oil", "watercolour", "ink"],
  start: "watercolour",
};
