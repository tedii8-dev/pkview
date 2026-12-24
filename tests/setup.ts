import 'fake-indexeddb/auto';


// jsdom Blob lacks arrayBuffer/text here; polyfill via FileReader.
const BlobProto: any = (globalThis as any).Blob?.prototype;

const readBlobBytes = async (blob: any): Promise<Uint8Array> => {
  if (blob && typeof blob.arrayBuffer === 'function' && blob.arrayBuffer !== BlobProto?.arrayBuffer) {
    try { return new Uint8Array(await blob.arrayBuffer()); } catch { /* fall through */ }
  }
  if (typeof Response !== 'undefined') {
    try { return new Uint8Array(await new Response(blob).arrayBuffer()); } catch { /* fall through */ }
  }
  return new Promise<Uint8Array>((resolveP, rejectP) => {
    const reader = new FileReader();
    reader.onload = () => resolveP(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => rejectP(reader.error);
    try { reader.readAsArrayBuffer(blob); } catch (err) { rejectP(err); }
  });
};

if (BlobProto) {
  BlobProto.arrayBuffer = async function () { return (await readBlobBytes(this)).buffer as ArrayBuffer; };
  BlobProto.text = async function () { return new TextDecoder().decode(await readBlobBytes(this)); };
}

// Node 21+ / jsdom expose URL.createObjectURL only in browsers; stub it.
const urlAny = URL as any;
if (!urlAny.createObjectURL) urlAny.createObjectURL = (blob: Blob) => `blob:http://localhost/${Math.random().toString(36).slice(2)}`;
if (!urlAny.revokeObjectURL) urlAny.revokeObjectURL = () => undefined;
if (!(globalThis as any).crypto?.randomUUID) {
  (globalThis as any).crypto = {
    ...(globalThis as any).crypto,
    randomUUID: () => `00000000-0000-4000-8000-${Math.random().toString(16).slice(2).padStart(12, '0')}`,
  };
}

// jsdom FileReader rejects Node-realm Blobs; convert foreign blobs first.
const JsdomFileReader: any = (globalThis as any).FileReader;
if (JsdomFileReader?.prototype) {
  const origReadDataURL = JsdomFileReader.prototype.readAsDataURL;
  const origReadArrayBuffer = JsdomFileReader.prototype.readAsArrayBuffer;
  const toJsdomBlob = async (blob: any) => {
    if (blob instanceof (globalThis as any).Blob) return blob;
    const bytes = await readBlobBytes(blob);
    return new (globalThis as any).Blob([bytes], { type: blob.type || '' });
  };
  JsdomFileReader.prototype.readAsDataURL = function (blob: any) {
    const self = this;
    void toJsdomBlob(blob).then(b => {
      try { origReadDataURL.call(self, b); }
      catch (e) { self.dispatchEvent?.(new Event('error')); }
    });
  };
  JsdomFileReader.prototype.readAsArrayBuffer = function (blob: any) {
    const self = this;
    void toJsdomBlob(blob).then(b => {
      try { origReadArrayBuffer.call(self, b); }
      catch (e) { self.dispatchEvent?.(new Event('error')); }
    });
  };
}
