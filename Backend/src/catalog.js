// A style is a phrase added to the prompt, so it works with any image model.
const styles = [
  { id: "none", name: "As written", suffix: "" },
  { id: "photo", name: "Photograph", suffix: "realistic photograph, natural light, 50mm lens, fine detail" },
  { id: "cinematic", name: "Cinematic", suffix: "cinematic film still, dramatic lighting, shallow depth of field" },
  { id: "anime", name: "Anime", suffix: "anime illustration, clean line work, painted background" },
  { id: "3d", name: "3D render", suffix: "3D render, soft studio lighting, smooth materials, global illumination" },
  { id: "oil", name: "Oil painting", suffix: "oil painting on canvas, visible brush strokes, rich colour" },
  { id: "watercolour", name: "Watercolour", suffix: "watercolour painting, soft washes, paper texture" },
  { id: "ink", name: "Ink drawing", suffix: "black ink drawing, cross-hatching, white paper" },
  { id: "pixel", name: "Pixel art", suffix: "pixel art, limited palette, crisp pixels" },
  { id: "isometric", name: "Isometric", suffix: "isometric miniature scene, clean geometry, soft shadows" },
];

// About one megapixel each, with both sides a multiple of 16.
const ratios = [
  { id: "1:1", name: "Square", width: 1024, height: 1024 },
  { id: "16:9", name: "Wide", width: 1344, height: 768 },
  { id: "4:3", name: "Landscape", width: 1152, height: 864 },
  { id: "3:4", name: "Portrait", width: 864, height: 1152 },
  { id: "9:16", name: "Tall", width: 768, height: 1344 },
];

const styleById = new Map(styles.map((s) => [s.id, s]));
const ratioById = new Map(ratios.map((r) => [r.id, r]));

module.exports = { styles, ratios, styleById, ratioById };
