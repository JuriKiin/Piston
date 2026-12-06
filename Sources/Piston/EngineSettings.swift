import Foundation

/// project.piston.json "tuning": engine tuning that a project keeps, for example what the Profiler plugin's auto-tune found.
///
///     "tuning": { "gridCellSize": "auto", "physicsIterations": 4 }
///
/// `gridCellSize` is a number of pixels or "auto" (follow the colliders' size, see SpatialGrid.autoCellSize).
/// ("engine" in that file is already the engine version.) Handed to the engine as `globalThis.__PISTON_PROJECT__.tuning` (the Game view gets it as the `tuning` query item, read by
/// Bridge/web/common.js; builds write it into main.js), and GameLoop applies it. Only the keys below, as numbers in their range, pass.
enum EngineSettings {
    static let ranges: [String: ClosedRange<Double>] = ["gridCellSize": 8...4096, "physicsIterations": 1...16]

    private static func config(_ project: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: project.appendingPathComponent("project.piston.json")) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// The valid "tuning" entries as a compact JSON object (also a valid JS object literal), or nil when there are none.
    static func json(project: URL) -> String? {
        guard let engine = config(project)?["tuning"] as? [String: Any] else { return nil }
        var out: [String: Any] = [:]
        for (key, range) in ranges {
            if let v = (engine[key] as? NSNumber)?.doubleValue, range.contains(v) { out[key] = v }
        }
        if engine["gridCellSize"] as? String == "auto" { out["gridCellSize"] = "auto" }
        guard !out.isEmpty, let data = try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// "fixedHz" as it is in the file right now (so a change made while the project is open applies at the next Play).
    static func fixedHz(project: URL) -> Double? {
        guard let hz = (config(project)?["fixedHz"] as? NSNumber)?.doubleValue, hz > 0, hz <= 1000 else { return nil }
        return hz
    }
}
