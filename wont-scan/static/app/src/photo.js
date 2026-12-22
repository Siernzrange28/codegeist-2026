// Shrinks a camera picture in the page: a JPEG for the ticket and a tiny one to show here.
'use strict';

const toBlob = (canvas, quality) =>
  new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', quality); });

const base64 = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

async function shrink(image, width, max) {
  let size = Math.min(width, image.width);
  let quality = 0.8;
  for (let i = 0; i < 8; i += 1) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(size));
    canvas.height = Math.max(1, Math.round((image.height * size) / image.width));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await toBlob(canvas, quality);
    if (blob && blob.size < max) return base64(blob);
    size *= 0.8;
    quality = Math.max(0.5, quality - 0.08);
  }
  throw new Error('too big');
}

async function prepare(file) {
  const image = await createImageBitmap(file);
  return {
    type: 'image/jpeg',
    photo: await shrink(image, 1000, 300 * 1000),
    thumb: await shrink(image, 200, 20 * 1000),
  };
}

module.exports = { prepare };
