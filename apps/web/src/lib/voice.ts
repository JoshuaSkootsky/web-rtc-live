/**
 * Minimal Web Speech API adapter (push-to-talk). Chrome-only today; the
 * interface is narrow enough to swap for a streaming STT service later.
 */

export interface VoiceUtterance {
  text: string;
  final: boolean;
}

export interface VoiceRecognition {
  supported: boolean;
  start(onUtterance: (utterance: VoiceUtterance) => void, onDone?: () => void): void;
  stop(): void;
}

export function createVoice(): VoiceRecognition {
  const Ctor = (
    window as unknown as {
      SpeechRecognition?: new () => any;
      webkitSpeechRecognition?: new () => any;
    }
  ).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => any })
      .webkitSpeechRecognition;

  if (!Ctor) {
    return {
      supported: false,
      start: () => undefined,
      stop: () => undefined,
    };
  }

  let recognition: any = null;

  return {
    supported: true,
    start(onUtterance, onDone) {
      this.stop();
      recognition = new Ctor();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = "en-US";
      recognition.maxAlternatives = 1;

      recognition.onresult = (event: any) => {
        for (let index = event.resultIndex; index < event.results.length; index++) {
          const result = event.results[index];
          onUtterance({
            text: result[0]?.transcript ?? "",
            final: result.isFinal,
          });
        }
      };
      recognition.onerror = () => onDone?.();
      recognition.onend = () => onDone?.();

      try {
        recognition.start();
      } catch {
        onDone?.();
      }
    },
    stop() {
      if (recognition) {
        try {
          recognition.stop();
        } catch {
          // already stopped
        }
        recognition = null;
      }
    },
  };
}
