/** Shrinks big photos so cards stay small enough to store and share. Throws if the file isn't an image. */
export async function readImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const k = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * k)
  canvas.height = Math.round(bitmap.height * k)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/webp', 0.88)
}
