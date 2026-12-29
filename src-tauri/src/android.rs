//! JNI bridge to the Android app module (`AndroidBridge.kt`).
//!
//! Keeps the desktop commands (`keychain`, `write_text_file`, `read_text_file`,
//! `open_url`) working on Android: secrets are wrapped by an Android Keystore
//! AES-GCM key, file dialogs return Storage Access Framework URIs, and links
//! open through an Android VIEW intent.

use jni::objects::{JClass, JObject, JString, JValue};
use jni::sys::jobject;
use jni::{JNIEnv, JavaVM};

fn jni_error(env: &mut JNIEnv<'_>, context: &str, err: jni::errors::Error) -> String {
    if let Ok(true) = env.exception_check() {
        let _ = env.exception_clear();
    }
    format!("{context}: {err}")
}

fn with_bridge<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce(&mut JNIEnv<'_>, &JObject<'_>, &JClass<'_>) -> Result<T, String>,
{
    let ctx = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(ctx.vm().cast()) }
        .map_err(|e| format!("android JVM unavailable: {e}"))?;
    let mut guard = vm
        .attach_current_thread()
        .map_err(|e| format!("android JVM attach failed: {e}"))?;
    let env = &mut *guard;
    // The context jobject is owned by the Android runtime for the app lifetime.
    let context = unsafe { JObject::from_raw(ctx.context() as jobject) };
    let loader = match env.call_method(&context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])
    {
        Ok(value) => value
            .l()
            .map_err(|e| jni_error(env, "android getClassLoader", e))?,
        Err(e) => return Err(jni_error(env, "android getClassLoader", e)),
    };
    let class_name = env
        .new_string("com.auoutline.app.AndroidBridge")
        .map_err(|e| jni_error(env, "android bridge class name", e))?;
    let class_object = match env.call_method(
        &loader,
        "loadClass",
        "(Ljava/lang/String;)Ljava/lang/Class;",
        &[JValue::Object(&class_name)],
    ) {
        Ok(value) => value
            .l()
            .map_err(|e| jni_error(env, "android bridge class", e))?,
        Err(e) => return Err(jni_error(env, "android bridge class", e)),
    };
    let class = JClass::from(class_object);
    f(env, &context, &class)
}

fn call_string(
    env: &mut JNIEnv<'_>,
    class: &JClass<'_>,
    context: &JObject<'_>,
    method: &str,
    arg: &str,
) -> Result<Option<String>, String> {
    let jarg = env
        .new_string(arg)
        .map_err(|e| jni_error(env, "android string arg", e))?;
    let result = match env.call_static_method(
        class,
        method,
        "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
        &[JValue::Object(context), JValue::Object(&jarg)],
    ) {
        Ok(value) => value,
        Err(e) => return Err(jni_error(env, method, e)),
    };
    let object = result.l().map_err(|e| jni_error(env, method, e))?;
    if object.as_raw().is_null() {
        return Ok(None);
    }
    let string = JString::from(object);
    let value = env
        .get_string(&string)
        .map_err(|e| jni_error(env, method, e))?;
    Ok(Some(value.into()))
}

fn call_void(
    env: &mut JNIEnv<'_>,
    class: &JClass<'_>,
    context: &JObject<'_>,
    method: &str,
    args: &[&str],
) -> Result<(), String> {
    let strings: Vec<JString<'_>> = args
        .iter()
        .map(|arg| env.new_string(arg))
        .collect::<Result<_, _>>()
        .map_err(|e| jni_error(env, "android string arg", e))?;
    let mut values = Vec::with_capacity(strings.len() + 1);
    values.push(JValue::Object(context));
    for string in &strings {
        values.push(JValue::Object(string));
    }
    let signature = match strings.len() {
        1 => "(Landroid/content/Context;Ljava/lang/String;)V",
        2 => "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)V",
        _ => return Err("unsupported android bridge signature".into()),
    };
    match env.call_static_method(class, method, signature, &values) {
        Ok(_) => Ok(()),
        Err(e) => Err(jni_error(env, method, e)),
    }
}

pub fn secret_read(account: &str) -> Result<Option<String>, String> {
    with_bridge(|env, context, class| call_string(env, class, context, "readSecret", account))
}

pub fn secret_write(account: &str, value: &str) -> Result<(), String> {
    with_bridge(|env, context, class| {
        call_void(env, class, context, "writeSecret", &[account, value])
    })
}

pub fn secret_delete(account: &str) -> Result<(), String> {
    with_bridge(|env, context, class| call_void(env, class, context, "deleteSecret", &[account]))
}

pub fn read_uri(uri: &str) -> Result<String, String> {
    with_bridge(|env, context, class| {
        call_string(env, class, context, "readUri", uri)?
            .ok_or_else(|| "android file read returned no data".into())
    })
}

pub fn write_uri(uri: &str, base64: &str) -> Result<(), String> {
    with_bridge(|env, context, class| call_void(env, class, context, "writeUri", &[uri, base64]))
}

pub fn display_name(uri: &str) -> Result<String, String> {
    with_bridge(|env, context, class| {
        Ok(call_string(env, class, context, "displayName", uri)?.unwrap_or_default())
    })
}

pub fn open_url(url: &str) -> Result<(), String> {
    with_bridge(|env, context, class| call_void(env, class, context, "openUrl", &[url]))
}

pub fn set_system_bars(background: &str, dark: bool) -> Result<(), String> {
    with_bridge(|env, context, class| {
        let jbackground = env
            .new_string(background)
            .map_err(|e| jni_error(env, "android string arg", e))?;
        let result = env.call_static_method(
            class,
            "setSystemBars",
            "(Landroid/content/Context;Ljava/lang/String;Z)V",
            &[
                JValue::Object(context),
                JValue::Object(&jbackground),
                JValue::Bool(if dark { 1 } else { 0 }),
            ],
        );
        match result {
            Ok(_) => Ok(()),
            Err(e) => Err(jni_error(env, "setSystemBars", e)),
        }
    })
}
