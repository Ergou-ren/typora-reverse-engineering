import AppKit
import UniformTypeIdentifiers

enum UnsavedChangesDecision: String {
    case save
    case discard
    case cancel
}

final class MarkdownDocument: NSDocument {
    private var initialCanonical = ""
    private(set) var lastSavedCanonical = ""
    private(set) var editorSurface: CustomTextKitInputSurface?
    var unsavedDecisionProvider: (() -> UnsavedChangesDecision)?
    var savePathProvider: (() -> String?)?
    private(set) var lastUnsavedDecision = "not-requested"
    private(set) var canCloseInvocationCount = 0

    override class var readableTypes: [String] { [UTType.plainText.identifier, "net.daringfireball.markdown"] }
    override class var writableTypes: [String] { [UTType.plainText.identifier, "net.daringfireball.markdown"] }

    var currentCanonical: String { editorSurface?.canonicalText ?? initialCanonical }
    override var isDocumentEdited: Bool { currentCanonical != lastSavedCanonical }

    private func presentUnsavedChangesAlert() -> UnsavedChangesDecision {
        let alert = NSAlert()
        alert.messageText = "Do you want to save the changes to this Markdown document?"
        alert.informativeText = "Your changes will be lost if you don't save them."
        alert.addButton(withTitle:"Save")
        alert.addButton(withTitle:"Don't Save")
        alert.addButton(withTitle:"Cancel")
        switch alert.runModal() {
        case .alertFirstButtonReturn: return .save
        case .alertSecondButtonReturn: return .discard
        default: return .cancel
        }
    }

    func resolveUnsavedChangesForAction() -> Bool {
        guard isDocumentEdited else {
            lastUnsavedDecision = "clean"
            return true
        }
        let decision = unsavedDecisionProvider?() ?? presentUnsavedChangesAlert()
        lastUnsavedDecision = decision.rawValue
        switch decision {
        case .cancel:
            return false
        case .discard:
            return true
        case .save:
            do {
                try saveExact()
                return true
            } catch {
                lastUnsavedDecision = "save-failed"
                return false
            }
        }
    }

    func installInitialDocument(_ source: String) throws {
        _ = try CoreDocument(source:source)
        initialCanonical = source
        lastSavedCanonical = source
    }

    override func makeWindowControllers() {
        guard let core = try? CoreDocument(source:initialCanonical) else { return }
        let surface = CustomTextKitInputSurface(core:core,frame:NSRect(x:0,y:0,width:720,height:430))
        surface.document = self
        editorSurface = surface
        savePathProvider = { [weak surface] in surface?.chooseSavePanelPath() }
        let window = NSWindow(contentRect:NSRect(x:130,y:130,width:760,height:500),styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false)
        window.title = "Markdown document architecture spike"
        let scrollView = NSScrollView(frame:NSRect(x:0,y:0,width:760,height:500))
        scrollView.hasVerticalScroller = true
        scrollView.borderType = .lineBorder
        scrollView.documentView = surface
        window.contentView = scrollView
        let controller = NSWindowController(window:window)
        addWindowController(controller)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(surface)
    }

    override func read(from data: Data, ofType typeName: String) throws {
        guard let source = String(data:data,encoding:.utf8) else {
            throw NSError(domain:"MarkdownDocument",code:1,userInfo:[NSLocalizedDescriptionKey:"input is not valid UTF-8"])
        }
        _ = try CoreDocument(source:source)
        initialCanonical = source
        lastSavedCanonical = source
    }

    override func data(ofType typeName: String) throws -> Data {
        Data(currentCanonical.utf8)
    }

    func loadReplacingContents(from path:String) throws {
        let url = URL(fileURLWithPath:path)
        let data = try Data(contentsOf:url)
        try read(from:data,ofType:UTType.plainText.identifier)
        let fresh = try CoreDocument(source:initialCanonical)
        editorSurface?.installDocumentCore(fresh)
        fileURL = url
    }

    func newEmptyDocument() throws {
        initialCanonical = ""
        lastSavedCanonical = ""
        let fresh = try CoreDocument(source:"")
        editorSurface?.installDocumentCore(fresh)
        fileURL = nil
    }

    func saveExact(to path:String? = nil) throws {
        let target: URL
        if let path { target = URL(fileURLWithPath:path) }
        else if let fileURL { target = fileURL }
        else if let chosen = savePathProvider?() { target = URL(fileURLWithPath:chosen) }
        else { throw NSError(domain:"MarkdownDocument",code:2,userInfo:[NSLocalizedDescriptionKey:"save requires a path for an unbound document"]) }
        let operation: NSDocument.SaveOperationType = target == fileURL ? .saveOperation : .saveAsOperation
        try writeSafely(to:target,ofType:UTType.plainText.identifier,for:operation)
        fileURL = target
        lastSavedCanonical = currentCanonical
    }

    override func canClose(withDelegate delegate: Any, shouldClose shouldCloseSelector: Selector?, contextInfo: UnsafeMutableRawPointer?) {
        canCloseInvocationCount += 1
        let shouldClose = resolveUnsavedChangesForAction()
        guard let selector = shouldCloseSelector,
              let target = delegate as? NSObject,
              target.responds(to:selector),
              let implementation = target.method(for:selector) else { return }
        typealias CloseCallback = @convention(c) (NSObject,Selector,NSDocument,Bool,UnsafeMutableRawPointer?) -> Void
        let callback = unsafeBitCast(implementation,to:CloseCallback.self)
        callback(target,selector,self,shouldClose,contextInfo)
    }

    static func openIndependentDocument(from path:String) throws -> MarkdownDocument {
        let url = URL(fileURLWithPath:path).standardizedFileURL
        if let existing = NSDocumentController.shared.documents.compactMap({ $0 as? MarkdownDocument }).first(where:{ $0.fileURL?.standardizedFileURL == url }) {
            if let window = existing.windowControllers.first?.window {
                window.makeKeyAndOrderFront(nil)
                if let surface = existing.editorSurface { window.makeFirstResponder(surface) }
            }
            return existing
        }
        let data = try Data(contentsOf:url)
        let document = MarkdownDocument()
        try document.read(from:data,ofType:UTType.plainText.identifier)
        document.fileURL = url
        NSDocumentController.shared.addDocument(document)
        document.makeWindowControllers()
        return document
    }

    static func newIndependentDocument() throws -> MarkdownDocument {
        let document = MarkdownDocument()
        try document.installInitialDocument("")
        NSDocumentController.shared.addDocument(document)
        document.makeWindowControllers()
        return document
    }

    func installFixtureBaseline(_ source:String) {
        initialCanonical = source
        lastSavedCanonical = source
    }
}
