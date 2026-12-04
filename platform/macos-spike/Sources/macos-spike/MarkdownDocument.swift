import AppKit
import UniformTypeIdentifiers

final class MarkdownDocument: NSDocument {
    private var initialCanonical = ""
    private(set) var lastSavedCanonical = ""
    private(set) var editorSurface: CustomTextKitInputSurface?

    override class var readableTypes: [String] { [UTType.plainText.identifier, "net.daringfireball.markdown"] }
    override class var writableTypes: [String] { [UTType.plainText.identifier, "net.daringfireball.markdown"] }

    var currentCanonical: String { editorSurface?.canonicalText ?? initialCanonical }
    override var isDocumentEdited: Bool { currentCanonical != lastSavedCanonical }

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
        else { throw NSError(domain:"MarkdownDocument",code:2,userInfo:[NSLocalizedDescriptionKey:"save requires a path for an unbound document"]) }
        try writeSafely(to:target,ofType:UTType.plainText.identifier,for:.saveOperation)
        fileURL = target
        lastSavedCanonical = currentCanonical
    }

    func installFixtureBaseline(_ source:String) {
        initialCanonical = source
        lastSavedCanonical = source
    }
}
