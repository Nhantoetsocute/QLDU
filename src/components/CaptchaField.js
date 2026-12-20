import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiUrl } from '../config/api';

export const EMPTY_CAPTCHA = { captchaId: '', captcha: '' };

// Controlled field: `value` is sent with the request body. Bump `refreshKey` after a submit, because a captcha is single use.
// `onChange` must be a state setter (stable identity).
const CaptchaField = ({ value, onChange, refreshKey, disabled }) => {
  const [image, setImage] = useState('');
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    setImage('');
    setFailed(false);
    onChange(EMPTY_CAPTCHA);
    // The server drops a code after 5 minutes (a lockout countdown can last longer), so fetch a new one first.
    const expiryId = setTimeout(() => setReload((count) => count + 1), 285000);
    (async () => {
      try {
        const response = await fetch(apiUrl('/api/auth/captcha'), { signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !data.captchaId || !data.image) throw new Error('CAPTCHA_UNAVAILABLE');
        if (!active) return;
        setImage(data.image);
        onChange({ captchaId: data.captchaId, captcha: '' });
      } catch {
        if (active) setFailed(true);
      } finally {
        clearTimeout(timeoutId);
      }
    })();
    return () => {
      active = false;
      clearTimeout(timeoutId);
      clearTimeout(expiryId);
      controller.abort();
    };
  }, [refreshKey, reload, onChange]);

  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <View style={styles.imageBox}>
          {image ? (
            <Image source={{ uri: image }} style={styles.image} resizeMode="contain" accessible accessibilityLabel="Ảnh mã xác nhận gồm 5 chữ số" />
          ) : failed ? (
            <Text accessibilityLiveRegion="polite" style={styles.error}>Không tải được mã. Nhấn nút đổi mã.</Text>
          ) : (
            <ActivityIndicator color="#D4AF37" accessibilityLabel="Đang tải mã xác nhận" />
          )}
        </View>
        <TouchableOpacity style={styles.refresh} onPress={() => setReload((count) => count + 1)} disabled={disabled} accessibilityRole="button" accessibilityLabel="Đổi mã xác nhận">
          <Ionicons name="refresh" size={24} color="#D4AF37" />
        </TouchableOpacity>
      </View>
      <View style={styles.inputWrapper}>
        <Ionicons name="shield-checkmark-outline" size={20} color="#D4AF37" style={styles.inputIcon} />
        <TextInput
          style={styles.input}
          placeholder="Nhập mã xác nhận"
          placeholderTextColor="#A9A9A9"
          keyboardType="number-pad"
          maxLength={5}
          value={value.captcha}
          onChangeText={(text) => onChange({ ...value, captcha: text.replace(/\D/g, '') })}
          editable={!disabled}
          accessibilityLabel="Nhập mã xác nhận"
        />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { marginBottom: 15 },
  row: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  imageBox: { flex: 1, height: 56, borderRadius: 12, overflow: 'hidden', justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0, 0, 0, 0.3)' },
  image: { width: '100%', height: '100%' },
  error: { color: '#FFD98A', fontSize: 12, textAlign: 'center', paddingHorizontal: 8 },
  refresh: { width: 48, height: 48, justifyContent: 'center', alignItems: 'center', marginLeft: 8 },
  inputWrapper: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(0, 0, 0, 0.3)', borderRadius: 12, paddingHorizontal: 15, height: 55, borderWidth: 1, borderColor: 'rgba(212, 175, 55, 0.3)' },
  inputIcon: { marginRight: 10 },
  input: { flex: 1, fontSize: 16, color: '#FFF' },
});

export default CaptchaField;
