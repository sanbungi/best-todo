package com.besttodo.android;

import java.util.List;

/** OS の音声認識ダイアログの結果を画面に渡す JSON にする。 */
final class VoiceResult {
    private VoiceResult() {
    }

    /** 認識結果の先頭候補を {"text":"..."} に。空なら {"error":"no-match"}。 */
    static String text(List<String> results) {
        if (results == null || results.isEmpty()) return error("no-match");
        StringBuilder json = new StringBuilder("{\"text\":");
        Json.appendString(json, results.get(0));
        return json.append('}').toString();
    }

    /** {"error":"..."} */
    static String error(String code) {
        StringBuilder json = new StringBuilder("{\"error\":");
        Json.appendString(json, code == null ? "" : code);
        return json.append('}').toString();
    }
}
