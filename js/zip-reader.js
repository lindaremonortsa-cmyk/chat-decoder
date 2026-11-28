// Reads the chat text out of a .zip file. On iPhone, WhatsApp's "Export Chat"
// makes "WhatsApp Chat - Name.zip" with the messages in "_chat.txt".
// Uses the browser's built-in DecompressionStream, so no library is needed.
(function (global) {
  "use strict";

  const END_OF_DIRECTORY_SIGNATURE = 0x06054b50;
  const DIRECTORY_ENTRY_SIGNATURE = 0x02014b50;
  const LOCAL_HEADER_SIGNATURE = 0x04034b50;
  const STORED = 0;
  const DEFLATED = 8;

  class ZipReadError extends Error {}

  function isZipFile(file) {
    return /\.zip$/i.test(file.name) || /zip/i.test(file.type);
  }

  // Lists the files in the zip from its central directory, found at the end of the file.
  function listEntries(view) {
    let endOffset = -1;
    for (let offset = view.byteLength - 22; offset >= Math.max(0, view.byteLength - 65557); offset--) {
      if (view.getUint32(offset, true) === END_OF_DIRECTORY_SIGNATURE) {
        endOffset = offset;
        break;
      }
    }
    if (endOffset < 0) throw new ZipReadError("That .zip file couldn't be opened. Is it complete?");

    const entryCount = view.getUint16(endOffset + 10, true);
    let offset = view.getUint32(endOffset + 16, true);
    const decoder = new TextDecoder();
    const entries = [];
    for (let index = 0; index < entryCount; index++) {
      if (view.getUint32(offset, true) !== DIRECTORY_ENTRY_SIGNATURE) break;
      const nameLength = view.getUint16(offset + 28, true);
      const extraLength = view.getUint16(offset + 30, true);
      const commentLength = view.getUint16(offset + 32, true);
      entries.push({
        name: decoder.decode(new Uint8Array(view.buffer, view.byteOffset + offset + 46, nameLength)),
        method: view.getUint16(offset + 10, true),
        compressedSize: view.getUint32(offset + 20, true),
        localHeaderOffset: view.getUint32(offset + 42, true),
      });
      offset += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  }

  async function readEntryBytes(view, entry) {
    const headerOffset = entry.localHeaderOffset;
    if (view.getUint32(headerOffset, true) !== LOCAL_HEADER_SIGNATURE) {
      throw new ZipReadError("That .zip file looks damaged. Try exporting the chat again.");
    }
    const dataStart = headerOffset + 30 + view.getUint16(headerOffset + 26, true) + view.getUint16(headerOffset + 28, true);
    const compressed = new Uint8Array(view.buffer, view.byteOffset + dataStart, entry.compressedSize);
    if (entry.method === STORED) return compressed;
    if (entry.method !== DEFLATED || typeof DecompressionStream === "undefined") {
      throw new ZipReadError("This browser can't unpack that .zip file. Unzip it in the Files app and upload the .txt inside.");
    }
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // Returns the text of the chat file inside the zip, preferring WhatsApp's "_chat.txt".
  async function readChatTextFromZip(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const textEntries = listEntries(view).filter((entry) => /\.txt$/i.test(entry.name) && !entry.name.startsWith("__MACOSX/"));
    if (textEntries.length === 0) {
      throw new ZipReadError("There's no chat .txt file in that .zip. Export the chat from WhatsApp again and upload the new file.");
    }
    const chatEntry = textEntries.find((entry) => /(^|\/)_chat\.txt$/i.test(entry.name)) || textEntries[0];
    return new TextDecoder("utf-8").decode(await readEntryBytes(view, chatEntry));
  }

  const api = { isZipFile, readChatTextFromZip, ZipReadError };
  global.ZipReader = api;
  if (typeof module !== "undefined") {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
