// The windows of the entry rows. "target" is the agent's application with two windows, "user" and "full-screen" the
// user's with one. Lines hold kind, window, wall ms, event uptime ms, source pid and a test-letter flag.
//
// usage: qa-windows <target|user|full-screen> <file it writes once it is ready> <file for the events> [display index | watch]
// xcrun swiftc -parse-as-library -o qa-windows windows.swift

import AppKit
import Darwin

@main
final class QaWindows: NSObject, NSApplicationDelegate, NSWindowDelegate {
  let role = CommandLine.arguments[1]
  let ready = CommandLine.arguments[2]
  let log = CommandLine.arguments[3]
  let option = CommandLine.arguments.dropFirst(4).first
  var windows: [NSWindow] = []
  var isReady = false
  var events: FileHandle?

  func window(_ title: String, _ x: CGFloat, _ y: CGFloat) -> NSWindow {
    var rect = NSRect(x: x, y: y, width: 380, height: 260)
    if let value = option, let index = Int(value) {
      guard NSScreen.screens.indices.contains(index) else { exit(2) }
      let frame = NSScreen.screens[index].visibleFrame
      rect.origin = NSPoint(x: frame.midX - 190, y: frame.midY - 130)
      if title == "CLICK HERE" { rect.origin.x = frame.minX + 10 }
    }
    let window = NSWindow(
      contentRect: rect, styleMask: [.titled, .resizable], backing: .buffered, defer: false)
    window.title = title
    window.delegate = self
    window.acceptsMouseMovedEvents = option == "watch"
    window.isReleasedWhenClosed = false
    window.contentView = NSTextView(frame: NSRect(x: 0, y: 0, width: 380, height: 260))
    window.makeKeyAndOrderFront(nil)
    windows.append(window)
    return window
  }

  func record(_ event: NSEvent, outside: Bool) {
    let kind: String
    switch event.type {
    case .keyDown: kind = "key"
    case .keyUp: kind = "keyUp"
    case .leftMouseDown: kind = "click"
    case .leftMouseUp: kind = "clickUp"
    case .scrollWheel: kind = "scroll"
    default: kind = "move"
    }
    let pid = event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) ?? -1
    let letter = option != "watch" && event.type == .keyDown && event.characters == "a" ? 1 : 0
    let line = "\(kind) \(outside ? 0 : event.windowNumber) \(Date().timeIntervalSince1970 * 1000) \(event.timestamp * 1000) \(pid) \(letter)\n"
    events?.write(Data(line.utf8))
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let fd = Darwin.open(log, O_WRONLY | O_APPEND | O_CREAT, 0o600)
    guard fd >= 0 else { exit(3) }
    events = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    var mask: NSEvent.EventTypeMask = [.keyDown, .leftMouseDown, .scrollWheel]
    if option == "watch" {
      mask.formUnion([.keyUp, .leftMouseUp, .mouseMoved])
      if role == "user" {
        guard NSEvent.addGlobalMonitorForEvents(matching: mask, handler: { [self] event in
          record(event, outside: true)
        }) != nil else { exit(4) }
      }
    }
    NSEvent.addLocalMonitorForEvents(matching: mask) { [self] event in
      record(event, outside: false)
      return event
    }
    if role == "target" {
      _ = window("CLICK HERE", 560, 420)
      _ = window("TARGET", 120, 420)
      windows.reverse()
    } else {
      let own = window("USER", 340, 100)
      own.collectionBehavior = .fullScreenPrimary
      if role == "full-screen" { own.toggleFullScreen(nil) }
    }
    NSApp.activate(ignoringOtherApps: true)
    announce()
  }

  func applicationDidBecomeActive(_ notification: Notification) { announce() }
  func windowDidBecomeKey(_ notification: Notification) { announce() }
  func windowDidEnterFullScreen(_ notification: Notification) { announce() }

  func announce() {
    guard !isReady, NSApp.isActive, let screen = NSScreen.screens.first, !windows.isEmpty else { return }
    guard role != "full-screen" || windows[0].styleMask.contains(.fullScreen) else { return }
    guard role != "target" || windows.count == 2 else { return }
    isReady = true
    let list = windows.map { window -> [String: Any] in
      let display = window.screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
      let index = window.screen.flatMap { NSScreen.screens.firstIndex(of: $0) }
      return ["display": display?.intValue ?? 0, "index": index ?? -1,
              "title": window.title, "id": String(window.windowNumber),
              "x": window.frame.midX, "y": screen.frame.height - window.frame.midY]
    }
    let record: [String: Any] = ["pid": Int(ProcessInfo.processInfo.processIdentifier), "windows": list]
    guard let data = try? JSONSerialization.data(withJSONObject: record) else { exit(3) }
    guard (try? data.write(to: URL(fileURLWithPath: ready), options: .atomic)) != nil else { exit(4) }
  }

  static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let delegate = QaWindows()
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
  }
}
