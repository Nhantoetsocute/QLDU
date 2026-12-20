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
  KeyboardAvoidingView,
  Platform,
  Dimensions,
  Animated,
  StatusBar,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons, FontAwesome5 } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAppTheme } from '../theme/ThemeContext';
import { apiUrl } from '../config/api';
import CaptchaField, { EMPTY_CAPTCHA } from '../components/CaptchaField';
import { Alert } from 'react-native';

const { width, height } = Dimensions.get('window');

// --- COMPONENT: TINH TÚ LẤP LÁNH (TWINKLING STARS) ---
const Star = ({ delay, top, left, size }) => {
  const opacity = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(0.5)).current;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.parallel([
          Animated.timing(opacity, {
            toValue: 0.8,
            duration: 1500 + Math.random() * 1000,
            delay: delay,
            useNativeDriver: true,
          }),
          Animated.timing(scale, {
            toValue: 1.2,
            duration: 1500 + Math.random() * 1000,
            delay: delay,
            useNativeDriver: true,
          }),
        ]),
        Animated.parallel([
          Animated.timing(opacity, {
            toValue: 0,
            duration: 1500 + Math.random() * 1000,
            useNativeDriver: true,
          }),
          Animated.timing(scale, {
            toValue: 0.5,
            duration: 1500 + Math.random() * 1000,
            useNativeDriver: true,
          }),
        ]),
      ])
    ).start();
  }, [delay]);

  return (
    <Animated.View
      style={{
        position: 'absolute',
        top: top,
        left: left,
        opacity: opacity,
        transform: [{ scale: scale }],
      }}
    >
      <Text style={{ color: '#D4AF37', fontSize: size, textShadowColor: '#D4AF37', textShadowRadius: 8 }}>
        ✦
      </Text>
    </Animated.View>
  );
};

const MagicalBackground = () => {
  // Tạo 25 ngôi sao lấp lánh ngẫu nhiên trên màn hình
  const stars = Array.from({ length: 25 }).map((_, i) => (
    <Star 
      key={i} 
      delay={Math.random() * 3000} 
      top={Math.random() * height} 
      left={Math.random() * width} 
      size={10 + Math.random() * 15} 
    />
  ));
  return <View style={StyleSheet.absoluteFill} pointerEvents="none">{stars}</View>;
};


// --- MÀN HÌNH CHÍNH: KHÔI PHỤC MẬT KHẨU ---
const ForgotPasswordScreen = ({ navigation }) => {
  const { isDarkMode, colors } = useAppTheme();

  const [step, setStep] = useState(1);
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [captcha, setCaptcha] = useState(EMPTY_CAPTCHA);
  const [captchaKey, setCaptchaKey] = useState(0);

  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Hiệu ứng mờ dần khi chuyển bước
  const fadeAnim = useRef(new Animated.Value(1)).current;

  const animateStepChange = (nextStep) => {
    Animated.sequence([
      Animated.timing(fadeAnim, { toValue: 0, duration: 200, useNativeDriver: true }),
      Animated.timing(fadeAnim, { toValue: 1, duration: 300, useNativeDriver: true }),
    ]).start();
    setTimeout(() => setStep(nextStep), 200);
  };

  const handleRequestOTP = async () => {
    if (isLoading) return;
    if (!email) {
      Alert.alert('Lỗi', 'Vui lòng nhập email');
      return;
    }
    if (!captcha.captcha) {
      Alert.alert('Lỗi', 'Vui lòng nhập mã xác nhận');
      return;
    }
    setIsLoading(true);
    try {
      const res = await fetch(apiUrl('/api/auth/forgot-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, ...captcha })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Có lỗi xảy ra');
      Alert.alert('Thành công', data.message);
      animateStepChange(2);
    } catch (error) {
      Alert.alert('Lỗi', error.message);
    } finally {
      setCaptchaKey((key) => key + 1);
      setIsLoading(false);
    }
  };

  const handleVerifyOTP = async () => {
    if (isLoading) return;
    if (!otp || otp.length !== 6) {
      Alert.alert('Lỗi', 'Vui lòng nhập đủ 6 số OTP');
      return;
    }
    setIsLoading(true);
    try {
      const res = await fetch(apiUrl('/api/auth/verify-otp'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, otp })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'OTP không hợp lệ');
      animateStepChange(3);
    } catch (error) {
      Alert.alert('Lỗi', error.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleResetPassword = async () => {
    if (isLoading) return;
    if (!newPassword || !confirmPassword) {
      Alert.alert('Lỗi', 'Vui lòng nhập đầy đủ thông tin');
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert('Lỗi', 'Mật khẩu xác nhận không trùng khớp');
      return;
    }
    setIsLoading(true);
    try {
      const res = await fetch(apiUrl('/api/auth/reset-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, otp, newPassword })
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === 'WEAK_PASSWORD' || data.error?.startsWith('Mật khẩu')) {
          setPasswordError(data.error || 'Mật khẩu cần dài ít nhất 12 ký tự và không phổ biến hoặc bị lộ.');
          return;
        }
        throw new Error(data.error || 'Có lỗi xảy ra');
      }
      Alert.alert('Thành công', 'Khôi phục mật khẩu thành công!', [
        { text: 'Đăng nhập', onPress: () => navigation?.navigate('Login') }
      ]);
    } catch (error) {
      Alert.alert('Lỗi', error.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleBack = () => {
    if (isLoading) return;
    if (step > 1) {
      animateStepChange(step - 1);
    } else {
      navigation?.goBack();
    }
  };

  return (
    <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
      <View style={[styles.container, { backgroundColor: colors.background }] }>
        <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} translucent backgroundColor="transparent" />
        
        {/* Nền ảnh máy pha cà phê sang trọng */}
        <BackgroundImage
          source={{ uri: 'https://images.unsplash.com/photo-1511920170033-f8396924c348?q=80&w=800&auto=format&fit=crop' }}
          style={styles.backgroundImage}
        >
          <View style={[styles.overlay, { backgroundColor: colors.overlay }]} />
          <MagicalBackground />

          <SafeAreaView style={{ flex: 1 }}>
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            >
              {/* Header Nút Back */}
              <View style={styles.header}>
                <TouchableOpacity style={styles.backButton} onPress={handleBack} disabled={isLoading}>
                  <Ionicons name="chevron-back" size={32} color="#D4AF37" />
                </TouchableOpacity>
              </View>

              <Animated.ScrollView style={{ opacity: fadeAnim }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
              
              {/* BƯỚC 1: NHẬP EMAIL */}
              {step === 1 && (
                <View style={styles.glassForm}>
                  <Text style={styles.title}>KHÔI PHỤC{'\n'}ĐẶC QUYỀN</Text>
                  <Text style={styles.subtitle}>
                    Nhập email định danh của bạn để chúng tôi gửi mã xác thực an toàn.
                  </Text>

                  <View style={styles.inputWrapper}>
                    <MaterialCommunityIcons name="email-outline" size={20} color="#D4AF37" style={styles.inputIcon} />
                    <TextInput
                      style={styles.input}
                      placeholder="Email của bạn"
                      placeholderTextColor="#A9A9A9"
                      keyboardType="email-address"
                      autoCapitalize="none"
                      value={email}
                      onChangeText={setEmail}
                      editable={!isLoading}
                    />
                  </View>
                  <CaptchaField value={captcha} onChange={setCaptcha} refreshKey={captchaKey} disabled={isLoading} />

                  <TouchableOpacity
                    style={[styles.mainButton, isLoading && styles.buttonDisabled]}
                    onPress={handleRequestOTP}
                    disabled={isLoading}
                    accessibilityLabel="Gửi mã xác thực"
                    accessibilityState={{ busy: isLoading, disabled: isLoading }}
                  >
                    {isLoading ? (
                      <ActivityIndicator color={styles.mainButtonText.color} accessibilityLabel="Đang gửi mã xác thực" />
                    ) : <Text style={styles.mainButtonText}>GỬI MÃ XÁC THỰC</Text>}
                  </TouchableOpacity>
                </View>
              )}

              {/* BƯỚC 2: XÁC NHẬN OTP */}
              {step === 2 && (
                <View style={styles.glassForm}>
                  <Text style={styles.title}>XÁC NHẬN{'\n'}DANH TÍNH</Text>
                  <Text style={styles.subtitle}>
                    Mã xác thực đã được gửi đến{'\n'}
                    <Text style={styles.highlightText}>{email || 'email của bạn'}</Text>.
                  </Text>

                  <View style={styles.inputWrapper}>
                    <FontAwesome5 name="key" size={16} color="#D4AF37" style={styles.inputIcon} />
                    <TextInput
                      style={styles.input}
                      placeholder="Nhập mã OTP (6 số)"
                      placeholderTextColor="#A9A9A9"
                      keyboardType="numeric"
                      maxLength={6}
                      value={otp}
                      onChangeText={setOtp}
                      editable={!isLoading}
                    />
                  </View>

                  <TouchableOpacity
                    style={[styles.mainButton, isLoading && styles.buttonDisabled]}
                    onPress={handleVerifyOTP}
                    disabled={isLoading}
                    accessibilityLabel="Xác thực mã OTP"
                    accessibilityState={{ busy: isLoading, disabled: isLoading }}
                  >
                    {isLoading ? (
                      <ActivityIndicator color={styles.mainButtonText.color} accessibilityLabel="Đang xác thực mã OTP" />
                    ) : <Text style={styles.mainButtonText}>TIẾP TỤC</Text>}
                  </TouchableOpacity>
                </View>
              )}

              {/* BƯỚC 3: ĐẶT MẬT KHẨU MỚI */}
              {step === 3 && (
                <View style={styles.glassForm}>
                  <Text style={styles.title}>THIẾT LẬP{'\n'}CHÌA KHÓA MỚI</Text>
                  <Text style={styles.subtitle}>
                    Tạo mật khẩu bảo mật mới cho tài khoản True Juice của bạn.
                  </Text>

                  <View style={styles.inputWrapper}>
                    <Ionicons name="lock-closed-outline" size={20} color="#D4AF37" style={styles.inputIcon} />
                    <TextInput
                      style={styles.input}
                      placeholder="Mật khẩu mới"
                      placeholderTextColor="#A9A9A9"
                      secureTextEntry={!showNewPassword}
                      value={newPassword}
                      onChangeText={(value) => { setNewPassword(value); setPasswordError(''); }}
                      editable={!isLoading}
                    />
                    <TouchableOpacity onPress={() => setShowNewPassword(!showNewPassword)} disabled={isLoading}>
                      <Ionicons name={showNewPassword ? 'eye-outline' : 'eye-off-outline'} size={20} color="#D4AF37" />
                    </TouchableOpacity>
                  </View>
                  <Text style={styles.passwordHint}>Dùng cụm mật khẩu dài và riêng biệt; backend sẽ kiểm tra mật khẩu phổ biến hoặc đã bị lộ.</Text>
                  {!!passwordError && <Text accessibilityLiveRegion="polite" style={styles.passwordError}>{passwordError}</Text>}

                  <View style={styles.inputWrapper}>
                    <Ionicons name="lock-closed-outline" size={20} color="#D4AF37" style={styles.inputIcon} />
                    <TextInput
                      style={styles.input}
                      placeholder="Xác nhận mật khẩu"
                      placeholderTextColor="#A9A9A9"
                      secureTextEntry={!showConfirmPassword}
                      value={confirmPassword}
                      onChangeText={setConfirmPassword}
                      editable={!isLoading}
                    />
                    <TouchableOpacity onPress={() => setShowConfirmPassword(!showConfirmPassword)} disabled={isLoading}>
                      <Ionicons name={showConfirmPassword ? 'eye-outline' : 'eye-off-outline'} size={20} color="#D4AF37" />
                    </TouchableOpacity>
                  </View>

                  <TouchableOpacity
                    style={[styles.mainButton, isLoading && styles.buttonDisabled]}
                    onPress={handleResetPassword}
                    disabled={isLoading}
                    accessibilityLabel="Hoàn tất đổi mật khẩu"
                    accessibilityState={{ busy: isLoading, disabled: isLoading }}
                  >
                    {isLoading ? (
                      <ActivityIndicator color={styles.mainButtonText.color} accessibilityLabel="Đang đổi mật khẩu" />
                    ) : <Text style={styles.mainButtonText}>HOÀN TẤT ĐỔI MẬT KHẨU</Text>}
                  </TouchableOpacity>
                </View>
              )}

              </Animated.ScrollView>
            </KeyboardAvoidingView>
          </SafeAreaView>
        </BackgroundImage>
      </View>
    </TouchableWithoutFeedback>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  backgroundImage: {
    flex: 1,
    resizeMode: 'cover',
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(20, 15, 10, 0.75)', // Nền tối ám chút nâu đen
  },
  header: {
    paddingHorizontal: 15,
    marginTop: Platform.OS === 'android' ? 40 : 10,
  },
  backButton: {
    padding: 10,
    alignSelf: 'flex-start',
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 25,
    paddingBottom: 50,
  },
  glassForm: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderRadius: 20,
    padding: 25,
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.3)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.5,
    shadowRadius: 20,
    elevation: 5,
  },
  title: {
    fontSize: 28,
    fontWeight: '800',
    color: '#D4AF37', // Vàng Gold
    letterSpacing: 2,
    lineHeight: 36,
    marginBottom: 10,
    textShadowColor: 'rgba(212, 175, 55, 0.3)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 5,
  },
  subtitle: {
    fontSize: 14,
    color: '#E0E0E0',
    marginBottom: 30,
    lineHeight: 22,
    opacity: 0.9,
  },
  highlightText: {
    fontWeight: 'bold',
    color: '#D4AF37',
    fontStyle: 'italic',
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    borderRadius: 12,
    marginBottom: 20,
    paddingHorizontal: 15,
    height: 55,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.1)', 
  },
  inputIcon: {
    marginRight: 10,
  },
  passwordHint: { color: '#E0E0E0', fontSize: 12, lineHeight: 18, marginTop: -8, marginBottom: 12 },
  passwordError: { color: '#FF9A9A', fontSize: 13, lineHeight: 19, marginBottom: 12 },
  input: {
    flex: 1,
    fontSize: 15,
    color: '#FFF',
  },
  mainButton: {
    backgroundColor: '#D4AF37',
    borderRadius: 12,
    height: 55,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 10,
    shadowColor: '#D4AF37',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.5,
    shadowRadius: 8,
    elevation: 5,
  },
  mainButtonText: {
    color: '#1A1A1A',
    fontSize: 16,
    fontWeight: 'bold',
    letterSpacing: 1.2,
  },
  buttonDisabled: { opacity: 0.7 },
});

export default ForgotPasswordScreen;
