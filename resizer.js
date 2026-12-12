/**
 * SmartResize AI Core Engine v2
 * Supports single & batch resizing, aspect-ratio lock, smart crop, sharpening, and binary-search target KB.
 */

export async function loadImageWithOrientation(file) {
  if ("createImageBitmap" in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (_) {
      // Fallback below
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function applyUnsharpMask(ctx, width, height, amount = 0.22) {
  if (amount <= 0 || width < 16 || height < 16 || width * height > 2500000) return;
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const copy = new Uint8ClampedArray(data);

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        const center = copy[idx + c];
        const neighbors =
          copy[((y - 1) * width + x) * 4 + c] +
          copy[((y + 1) * width + x) * 4 + c] +
          copy[(y * width + (x - 1)) * 4 + c] +
          copy[(y * width + (x + 1)) * 4 + c];
        const avg = neighbors / 4;
        const sharpened = center + amount * (center - avg);
        data[idx + c] = Math.max(0, Math.min(255, sharpened));
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

function drawCroppedAndScaled(source, targetW, targetH, smartCrop = true, sharpen = true) {
  const srcW = source.width;
  const srcH = source.height;

  let sx = 0, sy = 0, sw = srcW, sh = srcH;

  if (smartCrop && targetW > 0 && targetH > 0) {
    const targetRatio = targetW / targetH;
    const srcRatio = srcW / srcH;

    if (Math.abs(srcRatio - targetRatio) > 0.02) {
      if (srcRatio > targetRatio) {
        sw = Math.round(srcH * targetRatio);
        sx = Math.max(0, Math.round((srcW - sw) / 2));
      } else {
        sh = Math.round(srcW / targetRatio);
        sy = Math.max(0, Math.round((srcH - sh) * 0.35));
      }
    }
  }

  const outW = targetW > 0 ? Math.round(targetW) : sw;
  const outH = targetH > 0 ? Math.round(targetH) : sh;

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;

  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, outW, outH);

  if (sharpen && (outW < srcW || outH < srcH)) {
    applyUnsharpMask(ctx, outW, outH, 0.22);
  }

  return canvas;
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export async function smartResizeImage(file, options = {}) {
  const {
    width = 0,
    height = 0,
    targetMaxKb = 0,
    mimeType = "image/jpeg",
    smartCrop = true,
    sharpen = true,
    initialQuality = 0.85
  } = options;

  const source = await loadImageWithOrientation(file);
  let currentW = width > 0 ? width : source.width;
  let currentH = height > 0 ? height : source.height;

  if (width > 0 && !height) {
    currentH = Math.max(1, Math.round((source.height * width) / source.width));
  } else if (height > 0 && !width) {
    currentW = Math.max(1, Math.round((source.width * height) / source.height));
  }

  if (!targetMaxKb || targetMaxKb <= 0 || mimeType === "image/png") {
    const canvas = drawCroppedAndScaled(source, currentW, currentH, smartCrop, sharpen);
    const blob = await canvasToBlob(canvas, mimeType, initialQuality);
    if (source.close) source.close();
    return {
      blob,
      width: canvas.width,
      height: canvas.height,
      sizeKb: +(blob.size / 1024).toFixed(1),
      origSizeKb: +(file.size / 1024).toFixed(1),
      qualityUsed: initialQuality
    };
  }

  const maxBytes = targetMaxKb * 1024;
  let canvas = drawCroppedAndScaled(source, currentW, currentH, smartCrop, sharpen);

  let low = 0.15;
  let high = 0.95;
  let bestBlob = null;
  let bestQuality = low;

  for (let i = 0; i < 8; i++) {
    const mid = (low + high) / 2;
    const blob = await canvasToBlob(canvas, mimeType, mid);
    if (blob && blob.size <= maxBytes) {
      bestBlob = blob;
      bestQuality = mid;
      low = mid;
    } else {
      high = mid;
    }
  }

  let scaleFactor = 0.9;
  while ((!bestBlob || bestBlob.size > maxBytes) && scaleFactor >= 0.35) {
    const scaledW = Math.max(32, Math.round(currentW * scaleFactor));
    const scaledH = Math.max(32, Math.round(currentH * scaleFactor));
    canvas = drawCroppedAndScaled(source, scaledW, scaledH, smartCrop, sharpen);
    const blob = await canvasToBlob(canvas, mimeType, 0.72);
    if (blob) {
      bestBlob = blob;
      bestQuality = 0.72;
      if (blob.size <= maxBytes) break;
    }
    scaleFactor -= 0.1;
  }

  if (source.close) source.close();

  return {
    blob: bestBlob,
    width: canvas.width,
    height: canvas.height,
    sizeKb: +(bestBlob.size / 1024).toFixed(1),
    origSizeKb: +(file.size / 1024).toFixed(1),
    qualityUsed: +bestQuality.toFixed(2)
  };
}
