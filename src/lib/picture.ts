// Makes the picture of a new coin small, in the browser. That also removes what a photo says about where and when it was taken.
import { MAX_PICTURE_BYTES } from "./coinReviews";

/** Size and quality, tried in this order until the picture is small enough. */
const TRIES = [[400, 0.85], [400, 0.7], [320, 0.7], [256, 0.6], [128, 0.5]];

/** Cuts a square out of the middle and makes it a small JPEG, as a data URL. Throws if the file is not a picture. */
export async function makePicture(file: Blob): Promise<string> {
  const source = await createImageBitmap(file).catch(() => {
    throw new Error("That file is not a picture this browser can read");
  });
  const side = Math.min(source.width, source.height);
  for (const [size, quality] of TRIES) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#121518"; // Where the picture is transparent: a JPEG can't be
    context.fillRect(0, 0, size, size);
    context.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, size, size);
    const url = canvas.toDataURL("image/jpeg", quality);
    if (!url.startsWith("data:image/jpeg")) break; // This browser can't make one
    // Four letters hold three bytes
    if ((url.length - url.indexOf(",") - 1) * 0.75 <= MAX_PICTURE_BYTES) return url;
  }
  throw new Error("This picture can't be made small enough. Try a simpler one");
}
