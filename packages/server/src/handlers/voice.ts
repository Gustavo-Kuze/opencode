import { Integration } from "@opencode/core/integration"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-services"
import { AbsolutePath } from "@opencode/core/schema"
import { Voice } from "@opencode/core/voice"
import { InvalidRequestError, ServiceUnavailableError } from "@opencode/protocol/errors"
import { Global } from "@opencode/util/global"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { locationErrors } from "../location"

export const VoiceHandler = HttpApiBuilder.group(Api, "server.voice", (handlers) =>
  Effect.gen(function* () {
    const global = yield* Global.Service
    const locations = yield* LocationServiceMap.Service
    const services = locations.get(Location.Ref.make({ directory: AbsolutePath.make(global.config) }))
    return handlers
      .handle(
        "voice.models",
        Effect.fn("server.voice.models")(
          function* () {
            const voice = yield* Voice.Service
            return { data: yield* voice.models() }
          },
          Effect.provide(services),
          locationErrors,
        ),
      )
      .handle(
        "voice.session",
        Effect.fn("server.voice.session")(
          function* (request) {
            const voice = yield* Voice.Service
            const transport = yield* voice
              .session(request.payload)
              .pipe(
                Effect.mapError((error) =>
                  error._tag === "Voice.InvalidRequestError"
                    ? new InvalidRequestError({ message: error.message })
                    : new ServiceUnavailableError({ message: error.message, service: error.service }),
                ),
              )
            return { data: { transport } }
          },
          Effect.provide(services),
          locationErrors,
        ),
      )
      .handle(
        "voice.transcribe",
        Effect.fn("server.voice.transcribe")(
          function* (request) {
            const integrations = yield* Integration.Service
            const connection = yield* integrations.connection.active(Integration.ID.make("groq"))
            const credential = connection
              ? yield* integrations.connection.resolve(connection).pipe(
                  Effect.mapError(
                    () => new ServiceUnavailableError({ message: "The server's Groq key could not be used.", service: "groq" }),
                  ),
                )
              : undefined
            if (credential?.type !== "key")
              return yield* new ServiceUnavailableError({
                message: "Transcription needs a Groq API key on the server. Run `opencode auth login groq`.",
                service: "groq",
              })
            if (request.payload.byteLength === 0)
              return yield* new InvalidRequestError({ message: "The recording is empty." })
            if (request.payload.byteLength > MAX_AUDIO_BYTES)
              return yield* new InvalidRequestError({ message: "The recording is larger than 25 MB." })
            const form = new FormData()
            const audio = new Blob([Uint8Array.from(request.payload)], { type: `audio/${request.query.ext}` })
            form.append("file", audio, `audio.${request.query.ext}`)
            form.append("model", GROQ_TRANSCRIPTION_MODEL)
            form.append("response_format", "json")
            const response = yield* Effect.tryPromise({
              try: () =>
                fetch(GROQ_TRANSCRIPTIONS_URL, {
                  method: "POST",
                  headers: { authorization: `Bearer ${credential.key}` },
                  body: form,
                }),
              catch: () => new ServiceUnavailableError({ message: "Groq could not be reached.", service: "groq" }),
            })
            if (!response.ok)
              return yield* new ServiceUnavailableError({
                message: `Groq rejected the transcription request (HTTP ${response.status}).`,
                service: "groq",
              })
            const body = yield* Effect.tryPromise({
              try: () => response.json() as Promise<{ text: string }>,
              catch: () => new ServiceUnavailableError({ message: "Groq returned an unreadable response.", service: "groq" }),
            })
            return { data: { text: body.text } }
          },
          Effect.provide(services),
          locationErrors,
        ),
      )
  }),
)

// Groq's free plan accepts up to 25 MB per file.
const MAX_AUDIO_BYTES = 25 * 1024 * 1024
const GROQ_TRANSCRIPTION_MODEL = "whisper-large-v3-turbo"
const GROQ_TRANSCRIPTIONS_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
