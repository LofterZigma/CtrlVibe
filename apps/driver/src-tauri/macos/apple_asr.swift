// 苹果自带的语音识别（Speech 框架）。只负责把一段 16 kHz 单声道 PCM 转成文字，
// 录音仍由 Rust 端完成（键盘的 USB 麦克风 / 蓝牙音频帧），所以键盘麦克风也能用。
// 通过 C 接口给 Rust 调用，不依赖 Xcode 的新 SDK。
import Foundation
import Speech
import AVFoundation

private func resolveLocale(_ raw: String) -> Locale {
    let s = raw.trimmingCharacters(in: .whitespaces)
    if s.isEmpty { return Locale(identifier: Locale.preferredLanguages.first ?? "zh-CN") }
    switch s.lowercased() {
    case "zh", "zh-cn", "cn": return Locale(identifier: "zh-CN")
    case "en": return Locale(identifier: "en-US")
    case "ja": return Locale(identifier: "ja-JP")
    case "ko": return Locale(identifier: "ko-KR")
    case "fr": return Locale(identifier: "fr-FR")
    case "de": return Locale(identifier: "de-DE")
    case "es": return Locale(identifier: "es-ES")
    default: return Locale(identifier: s)
    }
}

private func put(_ text: String, _ buf: UnsafeMutablePointer<CChar>?, _ cap: Int32) {
    guard let buf = buf, cap > 0 else { return }
    let bytes = Array(text.utf8.prefix(Int(cap) - 1))
    for (i, b) in bytes.enumerated() { buf[i] = CChar(bitPattern: b) }
    buf[bytes.count] = 0
}

/// 语音识别权限。ask 为 true 时，没问过就弹窗并等用户回答。
/// 返回 0 未决定 / 1 被拒绝或受限 / 2 已授权
@_cdecl("cv_apple_auth")
public func cv_apple_auth(_ ask: Int32) -> Int32 {
    var st = SFSpeechRecognizer.authorizationStatus()
    if st == .notDetermined && ask != 0 {
        let sem = DispatchSemaphore(value: 0)
        SFSpeechRecognizer.requestAuthorization { _ in sem.signal() }
        _ = sem.wait(timeout: .now() + 120)
        st = SFSpeechRecognizer.authorizationStatus()
    }
    switch st {
    case .authorized: return 2
    case .notDetermined: return 0
    default: return 1
    }
}

/// 该语言能否在本机识别（不上传音频）。返回 1 可以 / 0 不行 / -1 系统不支持该语言
@_cdecl("cv_apple_on_device")
public func cv_apple_on_device(_ locale: UnsafePointer<CChar>?) -> Int32 {
    let loc = resolveLocale(locale.map { String(cString: $0) } ?? "")
    guard let r = SFSpeechRecognizer(locale: loc) else { return -1 }
    return r.supportsOnDeviceRecognition ? 1 : 0
}

/// 识别一段音频。返回 0 成功（文字写入 out），其它为失败（原因写入 err）。
/// 强制在本机识别：本机没有这个语言的识别模型时直接失败，不会把录音传到苹果服务器。
@_cdecl("cv_apple_asr")
public func cv_apple_asr(
    _ samples: UnsafePointer<Float>?, _ count: Int32, _ locale: UnsafePointer<CChar>?,
    _ out: UnsafeMutablePointer<CChar>?, _ outCap: Int32,
    _ err: UnsafeMutablePointer<CChar>?, _ errCap: Int32
) -> Int32 {
    guard let samples = samples, count > 0 else { put("没有音频", err, errCap); return 1 }
    guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
        put("没有语音识别权限", err, errCap); return 2
    }
    let loc = resolveLocale(locale.map { String(cString: $0) } ?? "")
    guard let recognizer = SFSpeechRecognizer(locale: loc), recognizer.isAvailable else {
        put("系统语音识别不可用（语言 \(loc.identifier)，请检查系统设置里的听写是否开启）", err, errCap); return 3
    }
    guard recognizer.supportsOnDeviceRecognition else {
        put("本机没有 \(loc.identifier) 的离线识别模型，请在「系统设置 → 键盘 → 听写」里下载该语言", err, errCap); return 4
    }
    guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false),
          let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
          let dst = pcm.floatChannelData?[0] else {
        put("无法创建音频缓冲", err, errCap); return 5
    }
    dst.update(from: samples, count: Int(count))
    pcm.frameLength = AVAudioFrameCount(count)

    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = false
    request.append(pcm)
    request.endAudio()

    // 回调放到自己的队列，不依赖主线程是否空闲
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    recognizer.queue = queue

    let sem = DispatchSemaphore(value: 0)
    let lock = NSLock()
    var text = ""
    var failure: String? = nil
    var finished = false
    let task = recognizer.recognitionTask(with: request) { result, error in
        lock.lock(); defer { lock.unlock() }
        if finished { return }
        if let result = result {
            text = result.bestTranscription.formattedString
            if result.isFinal { finished = true; sem.signal(); return }
        }
        if let error = error {
            // 没说话 / 没识别到内容时系统也会报错，有文字就当作成功
            if text.isEmpty { failure = error.localizedDescription }
            finished = true
            sem.signal()
        }
    }
    let waited = sem.wait(timeout: .now() + 90)
    lock.lock()
    let (t, f) = (text, failure)
    finished = true
    lock.unlock()
    if waited == .timedOut { task.cancel(); put("识别超时", err, errCap); return 6 }
    if let f = f { put(f, err, errCap); return 7 }
    put(t, out, outCap)
    return 0
}
