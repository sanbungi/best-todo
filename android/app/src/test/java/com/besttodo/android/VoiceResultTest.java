package com.besttodo.android;

import static org.junit.Assert.assertEquals;

import java.util.Arrays;
import java.util.Collections;

import org.junit.Test;

public class VoiceResultTest {
    @Test
    public void usesTheFirstCandidate() {
        assertEquals("{\"text\":\"hello\"}", VoiceResult.text(Arrays.asList("hello", "world")));
    }

    @Test
    public void noMatchForNullAndEmpty() {
        assertEquals("{\"error\":\"no-match\"}", VoiceResult.text(null));
        assertEquals("{\"error\":\"no-match\"}", VoiceResult.text(Collections.<String>emptyList()));
    }

    @Test
    public void escapesTextForTheScript() {
        assertEquals(
                "{\"text\":\"\\\"\\u003c/script\\u003e\\\\\\u000a\"}",
                VoiceResult.text(Arrays.asList("\"</script>\\\n")));
    }

    @Test
    public void error() {
        assertEquals("{\"error\":\"unsupported\"}", VoiceResult.error("unsupported"));
    }
}
