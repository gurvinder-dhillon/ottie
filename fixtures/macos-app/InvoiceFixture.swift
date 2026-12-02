import AppKit
import Foundation

final class FixtureAppDelegate: NSObject, NSApplicationDelegate {
  private var window: NSWindow!
  private var formContainer: NSView!
  private var secondaryContainer: NSView!
  private var invoiceField: NSTextField!
  private var amountField: NSTextField!
  private var secretField: NSSecureTextField!
  private var autoApproveCheck: NSButton!
  private var statusLabel: NSTextField!
  private var showingSecondary = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    // Safety auto-exit after 5 minutes so the fixture never lingers if killed externally.
    let timeoutSec: Double = Double(ProcessInfo.processInfo.environment["TASKWRIGHT_FIXTURE_TTL_SECONDS"] ?? "300") ?? 300
    DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSec) {
      NSApplication.shared.terminate(nil)
    }

    let rect = NSRect(x: 120, y: 120, width: 460, height: 340)
    window = NSWindow(
      contentRect: rect,
      styleMask: [.titled, .closable, .miniaturizable],
      backing: .buffered,
      defer: false
    )
    window.title = "Taskwright macOS Fixture"
    window.isReleasedWhenClosed = false

    let content = NSView(frame: rect)
    window.contentView = content

    formContainer = NSView(frame: NSRect(x: 0, y: 60, width: 460, height: 280))
    content.addSubview(formContainer)

    addLabel("Invoice Number", frame: NSRect(x: 24, y: 232, width: 140, height: 22), to: formContainer)
    invoiceField = NSTextField(frame: NSRect(x: 170, y: 230, width: 260, height: 26))
    invoiceField.placeholderString = "INV-0001"
    invoiceField.setAccessibilityIdentifier("invoice-number")
    invoiceField.setAccessibilityLabel("Invoice Number")
    formContainer.addSubview(invoiceField)

    addLabel("Amount", frame: NSRect(x: 24, y: 192, width: 140, height: 22), to: formContainer)
    amountField = NSTextField(frame: NSRect(x: 170, y: 190, width: 260, height: 26))
    amountField.placeholderString = "0.00"
    amountField.setAccessibilityIdentifier("invoice-amount")
    amountField.setAccessibilityLabel("Amount")
    formContainer.addSubview(amountField)

    addLabel("API Secret", frame: NSRect(x: 24, y: 152, width: 140, height: 22), to: formContainer)
    secretField = NSSecureTextField(frame: NSRect(x: 170, y: 150, width: 260, height: 26))
    secretField.placeholderString = "Secret token"
    secretField.setAccessibilityIdentifier("api-secret")
    secretField.setAccessibilityLabel("API Secret")
    formContainer.addSubview(secretField)

    autoApproveCheck = NSButton(checkboxWithTitle: "Auto Approve", target: nil, action: nil)
    autoApproveCheck.frame = NSRect(x: 170, y: 112, width: 200, height: 24)
    autoApproveCheck.setAccessibilityIdentifier("auto-approve")
    formContainer.addSubview(autoApproveCheck)

    let submitBtn = NSButton(title: "Submit Invoice", target: self, action: #selector(handleSubmit))
    submitBtn.frame = NSRect(x: 170, y: 66, width: 140, height: 32)
    submitBtn.bezelStyle = .rounded
    submitBtn.setAccessibilityIdentifier("submit-invoice")
    formContainer.addSubview(submitBtn)

    let resetBtn = NSButton(title: "Reset", target: self, action: #selector(handleReset))
    resetBtn.frame = NSRect(x: 320, y: 66, width: 110, height: 32)
    resetBtn.bezelStyle = .rounded
    resetBtn.setAccessibilityIdentifier("reset-form")
    formContainer.addSubview(resetBtn)

    statusLabel = NSTextField(labelWithString: "Ready")
    statusLabel.frame = NSRect(x: 24, y: 20, width: 410, height: 24)
    statusLabel.setAccessibilityIdentifier("submission-status")
    statusLabel.setAccessibilityLabel("Submission Status")
    formContainer.addSubview(statusLabel)

    // Secondary view used to test stale-ref invalidation (removes Submit Invoice from the AX tree).
    secondaryContainer = NSView(frame: NSRect(x: 0, y: 60, width: 460, height: 280))
    let secondaryLabel = NSTextField(labelWithString: "Secondary View Active")
    secondaryLabel.frame = NSRect(x: 24, y: 180, width: 410, height: 28)
    secondaryLabel.setAccessibilityIdentifier("secondary-status")
    secondaryContainer.addSubview(secondaryLabel)

    let switchBtn = NSButton(title: "Switch View", target: self, action: #selector(handleSwitchView))
    switchBtn.frame = NSRect(x: 24, y: 16, width: 140, height: 32)
    switchBtn.bezelStyle = .rounded
    switchBtn.setAccessibilityIdentifier("switch-view")
    content.addSubview(switchBtn)

    // Present without stealing focus unless activated externally.
    window.orderFront(nil)
  }

  private func addLabel(_ text: String, frame: NSRect, to view: NSView) {
    let label = NSTextField(labelWithString: text)
    label.frame = frame
    view.addSubview(label)
  }

  @objc private func handleSubmit() {
    let invoice = invoiceField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let amount = amountField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let approved = autoApproveCheck.state == .on ? "approved" : "pending"
    let hasSecret = !secretField.stringValue.isEmpty ? "secret-set" : "no-secret"
    // Never echo raw secretField.stringValue in UI text.
    statusLabel.stringValue = "Submitted: \(invoice) (\(amount), \(approved), \(hasSecret))"
  }

  @objc private func handleReset() {
    invoiceField.stringValue = ""
    amountField.stringValue = ""
    secretField.stringValue = ""
    autoApproveCheck.state = .off
    statusLabel.stringValue = "Ready"
  }

  @objc private func handleSwitchView() {
    showingSecondary.toggle()
    if showingSecondary {
      formContainer.removeFromSuperview()
      window.contentView?.addSubview(secondaryContainer)
    } else {
      secondaryContainer.removeFromSuperview()
      window.contentView?.addSubview(formContainer)
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    return true
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = FixtureAppDelegate()
app.delegate = delegate
app.run()
