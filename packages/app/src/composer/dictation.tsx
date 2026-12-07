import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Tooltip } from "@opencode/ui/tooltip"
import { createSignal, onCleanup } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { showToast } from "@/shell/notifications/toast"
import type { ComposerEditorModel } from "./editor/interaction"

type Phase = "idle" | "recording" | "transcribing"

/** Records from the microphone and inserts the Groq transcription at the draft's cursor. Click once to start, again to stop. */
export function ComposerDictation(props: { controller: ComposerEditorModel; disabled?: boolean; touch?: boolean }) {
  const sdk = useServerSDK()
  const language = useLanguage()
  const [phase, setPhase] = createSignal<Phase>("idle")
  let recorder: MediaRecorder | undefined
  let stream: MediaStream | undefined
  let chunks: Blob[] = []

  const release = () => {
    stream?.getTracks().forEach((track) => track.stop())
    stream = undefined
    recorder = undefined
  }

  onCleanup(release)

  const fail = (title: string) => {
    release()
    chunks = []
    setPhase("idle")
    showToast({ variant: "error", title })
  }

  const insert = (text: string) => {
    const current = props.controller.value()
    const separator = current && !/\s$/.test(current) ? " " : ""
    // Inserting through the editor keeps the caret, undo and the draft's own input handling, as paste does.
    props.controller.restoreCaret()
    document.execCommand("insertText", false, separator + text)
  }

  const transcribe = async (blob: Blob, mime: string) => {
    const ext = mime.startsWith("audio/mp4") ? "mp4" : mime.startsWith("audio/ogg") ? "ogg" : "webm"
    const payload = new Uint8Array(await blob.arrayBuffer())
    const result = await sdk.api.experimental.voice.transcribe({ ext, payload }).catch(() => undefined)

    setPhase("idle")

    if (!result) return fail(language.t("composer.dictation.failed"))

    const text = result.text.trim()

    if (text) insert(text)
  }

  const start = async () => {
    const media = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => undefined)

    if (!media) return fail(language.t("composer.dictation.microphone"))
    stream = media
    chunks = []
    const next = new MediaRecorder(media)

    next.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) chunks.push(event.data)
    })
    next.addEventListener("stop", () => {
      const mime = next.mimeType || "audio/webm"
      const blob = new Blob(chunks, { type: mime })

      chunks = []
      release()
      void transcribe(blob, mime)
    })
    recorder = next
    next.start()
    setPhase("recording")
  }

  const toggle = () => {
    if (phase() === "transcribing") return

    if (phase() === "idle") return void start()

    setPhase("transcribing")
    recorder?.stop()
  }

  const label = () => {
    if (phase() === "recording") return language.t("composer.dictation.stop")

    if (phase() === "transcribing") return language.t("composer.dictation.transcribing")

    return language.t("composer.dictation.start")
  }

  return (
    <Tooltip placement="top" value={label()}>
      <IconButton
        data-action="composer-dictation"
        data-state={phase()}
        type="button"
        icon={<Icon name="outline-wave-audio" />}
        variant={phase() === "recording" ? "contrast" : "ghost-muted"}
        size={props.touch ? undefined : "large"}
        class={props.touch ? "size-11 rounded-lg" : undefined}
        onMouseDown={props.touch ? (event: MouseEvent) => event.preventDefault() : undefined}
        disabled={props.disabled || phase() === "transcribing"}
        aria-label={label()}
        aria-pressed={phase() === "recording"}
        onClick={toggle}
      />
    </Tooltip>
  )
}
