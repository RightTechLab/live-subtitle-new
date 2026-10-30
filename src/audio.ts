export type PcmStream = AsyncIterable<Uint8Array> & {
  readonly sampleRateHz: 16000;
  readonly channels: 1;
  readonly encoding: "pcm_s16le";
};

/** Only capture entry point. Real adapters call this. Fixture does not. */
export function readPcm(): PcmStream {
  throw new Error("not implemented: FOH PCM capture is not wired");
}
