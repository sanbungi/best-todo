package com.besttodo.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class UpdateCheckTest {
    @Test
    public void versionComesFromTheLatestReleaseRedirect() {
        assertEquals("0.2.0", UpdateCheck.versionFromLocation(
                "https://github.com/sanbungi/best-todo/releases/tag/v0.2.0"));
        assertEquals("1.0.0-beta.1", UpdateCheck.versionFromLocation(
                "https://github.com/sanbungi/best-todo/releases/tag/v1.0.0-beta.1"));
        assertNull(UpdateCheck.versionFromLocation("https://github.com/sanbungi/best-todo/releases"));
        assertNull(UpdateCheck.versionFromLocation(
                "https://github.com/sanbungi/best-todo/releases/tag/nightly"));
        assertNull(UpdateCheck.versionFromLocation(null));
    }

    @Test
    public void comparesVersionsNumerically() {
        assertTrue(UpdateCheck.isNewer("0.10.0", "0.9.9"));
        assertTrue(UpdateCheck.isNewer("1.0.0", "0.99.99"));
        assertFalse(UpdateCheck.isNewer("0.1.0", "0.1.0"));
        assertFalse(UpdateCheck.isNewer("0.1.0", "0.2.0"));
    }

    @Test
    public void prereleasesAreOlderThanTheirRelease() {
        assertTrue(UpdateCheck.isNewer("1.0.0", "1.0.0-beta.2"));
        assertFalse(UpdateCheck.isNewer("1.0.0-beta.2", "1.0.0"));
        assertTrue(UpdateCheck.isNewer("1.0.0-beta.10", "1.0.0-beta.2"));
        assertTrue(UpdateCheck.isNewer("1.0.0-rc.1", "1.0.0-beta.2"));
    }

    @Test
    public void buildsReleaseAssetUrls() {
        assertEquals("https://github.com/sanbungi/best-todo/releases/download/v1.2.3/best-todo-1.2.3.apk",
                UpdateCheck.apkUrl("1.2.3"));
        assertEquals("https://github.com/sanbungi/best-todo/releases/download/v1.2.3/SHA256SUMS",
                UpdateCheck.checksumsUrl("1.2.3"));
    }

    @Test
    public void readsSha256sumEntriesInTextAndBinaryMode() {
        String hash = "ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789";
        assertEquals(hash.toLowerCase(), UpdateCheck.sha256For(hash + "  app.apk\n", "app.apk"));
        assertEquals(hash.toLowerCase(), UpdateCheck.sha256For(hash + " *app.apk\n", "app.apk"));
        assertNull(UpdateCheck.sha256For(hash + "  other.apk\n", "app.apk"));
        assertNull(UpdateCheck.sha256For("not-a-hash  app.apk\n", "app.apk"));
        assertNull(UpdateCheck.sha256For(hash + " app.apk\n", "app.apk"));
    }
}
