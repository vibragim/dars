/** Обложка плейлиста: картинка с телефона или компьютера → JPEG 960×540. */
const WIDTH = 960;
const HEIGHT = 540;

/**
 * Какую часть картинки взять, чтобы заполнить кадр 16:9 без полос: середину по
 * длинной стороне.
 */
export function cropTo(width: number, height: number, ratio = WIDTH / HEIGHT) {
  const wide = width / height > ratio;
  const w = wide ? height * ratio : width;
  const h = wide ? height : width / ratio;
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

export async function makeCover(file: Blob): Promise<Blob> {
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  // у PNG с прозрачностью фон иначе стал бы чёрным
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.imageSmoothingQuality = 'high';
  const { x, y, w, h } = cropTo(image.width, image.height);
  ctx.drawImage(image, x, y, w, h, 0, 0, WIDTH, HEIGHT);
  image.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('jpeg'))), 'image/jpeg', 0.85),
  );
}
