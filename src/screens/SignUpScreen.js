import BackgroundImage from '../components/BackgroundImage';
import React, { useState, useEffect, useRef } from 'react';
import {
  ActivityIndicator,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  TouchableWithoutFeedback,
  Keyboard,
  StyleSheet,
  Dimensions,
  Animated,
  StatusBar,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Easing,
  Alert,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useAppTheme } from '../theme/ThemeContext';
import { apiUrl } from '../config/api';
import CaptchaField, { EMPTY_CAPTCHA } from '../components/CaptchaField';

const { width, height } = Dimensions.get('window');

const Particle = ({ delay, startX, size }) => {
  const translateY = useRef(new Animated.Value(height)).current;
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.loop(
      Animated.timing(translateY, {
        toValue: -100,
        duration: 8000 + Math.random() * 5000,
        delay: delay,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    ).start();

    Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.6 + Math.random() * 0.4,
          duration: 1000 + Math.random() * 2000,
          delay: delay,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0,
          duration: 1000 + Math.random() * 2000,
          useNativeDriver: true,
        }),
      ])
    ).start();
  }, [delay]);

  return (
    <Animated.View
      style={{
        position: 'absolute',
        left: startX,
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: '#D4AF37',
        shadowColor: '#D4AF37',
        shadowOffset: { width: 0, height: 0 },
        shadowOpacity: 0.8,
        shadowRadius: 5,
        elevation: 5,
        transform: [{ translateY }],
        opacity: opacity,
      }}
    />
  );
};

const FloatingGoldDust = React.memo(() => {
  const particles = Array.from({ length: 30 }).map((_, i) => (
    <Particle 
      key={i} 
      delay={Math.random() * 8000} 
      startX={Math.random() * width} 
      size={2 + Math.random() * 4} 
    />
  ));
  return <View style={StyleSheet.absoluteFill} pointerEvents="none">{particles}</View>;
});

const SignUpScreen = ({ navigation }) => {
  const { isDarkMode, colors } = useAppTheme();

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [captcha, setCaptcha] = useState(EMPTY_CAPTCHA);
  const [captchaKey, setCaptchaKey] = useState(0);

  const handleRegister = async () => {
    if (!fullName || !email || !password) {
      Alert.alert("Lỗi", "Vui lòng nhập đầy đủ Tên, Email và Mật khẩu!");
      return;
    }
    if (!captcha.captcha) {
      Alert.alert("Lỗi", "Vui lòng nhập mã xác nhận!");
      return;
    }

    setIsLoading(true);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10 giây timeout

    try {
      const API_URL = apiUrl('/api/auth/register');
      const response = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userName: fullName,
          email: email,
          password: password,
          phone: phone,
          ...captcha
        }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);
      const data = await response.json();
      
      if (response.ok) {
        Alert.alert("Thành công!", "Khởi tạo thành viên thành công! Mời bạn đăng nhập.", [
          { text: "Đăng nhập ngay", onPress: () => navigation?.navigate('Login') }
        ]);
      } else if (data.code === 'WEAK_PASSWORD' || data.error?.startsWith('Mật khẩu')) {
        setPasswordError(data.error || 'Mật khẩu cần dài ít nhất 12 ký tự và không phổ biến hoặc bị lộ.');
      } else {
        Alert.alert("Đăng ký thất bại", data.error || "Gặp sự cố khi kết nối!");
      }
    } catch (error) {
      if (error?.name === 'AbortError' || error?.message === 'Aborted') {
        Alert.alert("Lỗi mạng", "Yêu cầu quá hạn. Máy chủ không phản hồi!");
      } else {
        console.error(error);
        Alert.alert("Lỗi mạng", "Cổng kết nối bị đóng. Hãy kiểm tra địa chỉ IPv4.");
      }
    } finally {
      clearTimeout(timeoutId);
      setCaptchaKey((key) => key + 1);
      setIsLoading(false);
    }
  };

  return (
    <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
      <View style={[styles.container, { backgroundColor: colors.background }]}> 
        <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} translucent backgroundColor="transparent" />
        <BackgroundImage
          source={require('../../assets/images/tra_chanh.webp')}
          style={styles.backgroundImage}
        >
          <View style={[styles.overlay, { backgroundColor: colors.overlay }]} />
          <FloatingGoldDust />
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            <ScrollView 
              contentContainerStyle={styles.scrollContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <TouchableOpacity style={styles.backButton} onPress={() => navigation?.goBack()} disabled={isLoading}>
                <Ionicons name="chevron-back" size={32} color="#D4AF37" />
              </TouchableOpacity>

            <View style={styles.headerContainer}>
              <Text style={styles.title}>TRỞ THÀNH{'\n'}THÀNH VIÊN</Text>
              <Text style={styles.subtitle}>Mở khóa những đặc quyền thượng lưu cùng True Juice.</Text>
            </View>

            <View style={styles.glassForm}>
              <View style={styles.inputWrapper}>
                <Ionicons name="person-outline" size={20} color="#D4AF37" style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Họ và tên của bạn"
                  placeholderTextColor="#A9A9A9"
                  value={fullName}
                  onChangeText={setFullName}
                  editable={!isLoading}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="call-outline" size={20} color="#D4AF37" style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Số điện thoại"
                  placeholderTextColor="#A9A9A9"
                  keyboardType="phone-pad"
                  value={phone}
                  onChangeText={setPhone}
                  editable={!isLoading}
                />
              </View>

              <View style={styles.inputWrapper}>
                <MaterialCommunityIcons name="email-outline" size={20} color="#D4AF37" style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Địa chỉ Email"
                  placeholderTextColor="#A9A9A9"
                  keyboardType="email-address"
                  autoCapitalize="none"
                  value={email}
                  onChangeText={setEmail}
                  editable={!isLoading}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="lock-closed-outline" size={20} color="#D4AF37" style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Mật khẩu bảo mật"
                  placeholderTextColor="#A9A9A9"
                  secureTextEntry={!showPassword}
                  value={password}
                  onChangeText={(value) => { setPassword(value); setPasswordError(''); }}
                  editable={!isLoading}
                />
                <TouchableOpacity onPress={() => setShowPassword(!showPassword)} disabled={isLoading}>
                  <Ionicons
                    name={showPassword ? 'eye-outline' : 'eye-off-outline'}
                    size={20}
                    color="#D4AF37"
                  />
                </TouchableOpacity>
              </View>
              <Text style={styles.passwordHint}>Dùng cụm mật khẩu dài, riêng biệt; tránh thông tin cá nhân và mật khẩu đã dùng ở nơi khác. Không cần ép dùng một loại ký tự cụ thể.</Text>
              {!!passwordError && <Text accessibilityLiveRegion="polite" style={styles.passwordError}>{passwordError}</Text>}
              <CaptchaField value={captcha} onChange={setCaptcha} refreshKey={captchaKey} disabled={isLoading} />

              <TouchableOpacity 
                style={[styles.submitButton, isLoading && { opacity: 0.7 }]} 
                onPress={handleRegister}
                disabled={isLoading}
              >
                {isLoading ? (
                  <ActivityIndicator color={styles.submitButtonText.color} accessibilityLabel="Đang xử lý" />
                ) : (
                  <Text style={styles.submitButtonText}>MỞ KHÓA ĐẶC QUYỀN</Text>
                )}
              </TouchableOpacity>
            </View>

            <View style={styles.loginContainer}>
              <Text style={styles.loginText}>Đã sở hữu thẻ thành viên? </Text>
              <TouchableOpacity onPress={() => navigation?.navigate('Login')} disabled={isLoading}>
                <Text style={styles.loginLink}>Đăng nhập</Text>
              </TouchableOpacity>
            </View>
            </ScrollView>
          </KeyboardAvoidingView>
        </BackgroundImage>
      </View>
    </TouchableWithoutFeedback>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  backgroundImage: { flex: 1, resizeMode: 'cover' },
  overlay: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(15, 15, 15, 0.75)' },
  scrollContent: { flexGrow: 1, paddingHorizontal: 25, paddingTop: 50, paddingBottom: 40 },
  backButton: { marginTop: 10, marginBottom: 20, marginLeft: -10, width: 40 },
  headerContainer: { marginBottom: 35 },
  title: { fontSize: 32, fontWeight: '800', color: '#D4AF37', letterSpacing: 2, lineHeight: 40, textShadowColor: 'rgba(212, 175, 55, 0.4)', textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 8 },
  subtitle: { fontSize: 15, color: '#E0E0E0', marginTop: 10, lineHeight: 22, opacity: 0.9 },
  glassForm: { backgroundColor: 'rgba(255, 255, 255, 0.08)', borderRadius: 20, padding: 25, borderWidth: 1, borderColor: 'rgba(212, 175, 55, 0.3)', shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.5, shadowRadius: 20, elevation: 5 },
  inputWrapper: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(0, 0, 0, 0.4)', borderRadius: 12, marginBottom: 18, paddingHorizontal: 15, height: 55, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.1)' },
  inputIcon: { marginRight: 10 },
  input: { flex: 1, fontSize: 15, color: '#FFF' },
  passwordHint: { color: '#D5D5D5', fontSize: 12, lineHeight: 18, marginTop: -8, marginBottom: 12 },
  passwordError: { color: '#FF9A9A', fontSize: 13, lineHeight: 19, marginBottom: 12 },
  submitButton: { backgroundColor: '#D4AF37', borderRadius: 12, height: 55, justifyContent: 'center', alignItems: 'center', marginTop: 15, shadowColor: '#D4AF37', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.5, shadowRadius: 8, elevation: 5 },
  submitButtonText: { color: '#1A1A1A', fontSize: 16, fontWeight: 'bold', letterSpacing: 1.5 },
  loginContainer: { flexDirection: 'row', justifyContent: 'center', marginTop: 40 },
  loginText: { color: '#E0E0E0', fontSize: 15 },
  loginLink: { color: '#D4AF37', fontSize: 15, fontWeight: 'bold', textDecorationLine: 'underline' }
});

export default SignUpScreen;