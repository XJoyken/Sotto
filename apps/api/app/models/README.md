# Silero VAD model

`silero_vad.onnx` is the Silero VAD model from the
[snakers4/silero-vad](https://github.com/snakers4/silero-vad) project, downloaded from
<https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx>.

The model is MIT-licensed. It is vendored here so the API and CI never download a model at
test time and so the API needs only ONNX Runtime, not PyTorch.

The exported graph takes:

- `input` — `float32[1, 576]`: 64 samples of context followed by the current 512-sample
  (32 ms at 16 kHz) window;
- `state` — `float32[2, 1, 128]`: the recurrent state;
- `sr` — `int64` scalar sample rate (`16000`).

It returns the speech probability and the next state. `app/audio.py` implements this state
handling.
