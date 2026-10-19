package com.besttodo.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class PasskeyReturnTest {
    @Test
    public void readsTheLoginCode() {
        assertEquals(
                "{\"passkey_state\":\"abc\",\"passkey_code\":\"x-y_z\",\"passkey_result\":\"\",\"passkey_error\":\"\"}",
                PasskeyReturn.toJson("com.besttodo.android://passkey?passkey_code=x-y_z&passkey_state=abc"));
    }

    @Test
    public void readsRegistrationAndCancellation() {
        assertEquals(
                "{\"passkey_state\":\"s\",\"passkey_code\":\"\",\"passkey_result\":\"registered\",\"passkey_error\":\"\"}",
                PasskeyReturn.toJson("com.besttodo.android://passkey?passkey_result=registered&passkey_state=s"));
        assertEquals(
                "{\"passkey_state\":\"s\",\"passkey_code\":\"\",\"passkey_result\":\"\",\"passkey_error\":\"cancelled\"}",
                PasskeyReturn.toJson("com.besttodo.android://passkey?passkey_error=cancelled&passkey_state=s&other=1"));
    }

    @Test
    public void escapesValuesForTheScript() {
        assertEquals(
                "{\"passkey_state\":\"\\\"\\u003c/script\\u003e\\\\\",\"passkey_code\":\"\",\"passkey_result\":\"\",\"passkey_error\":\"\"}",
                PasskeyReturn.toJson("com.besttodo.android://passkey?passkey_state=%22%3C%2Fscript%3E%5C"));
    }

    @Test
    public void ignoresOtherLinks() {
        assertNull(PasskeyReturn.toJson(null));
        assertNull(PasskeyReturn.toJson("https://passkey?passkey_state=a"));
        assertNull(PasskeyReturn.toJson("com.besttodo.android://other?passkey_state=a"));
        assertNull(PasskeyReturn.toJson("com.besttodo.android://passkey?passkey_code=a"));
        assertNull(PasskeyReturn.toJson("not a uri"));
    }
}
