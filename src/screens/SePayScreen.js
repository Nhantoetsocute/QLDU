import React, { useState, useEffect, useRef, useCallback } from 'react';
import { View, StyleSheet, ActivityIndicator, Alert, SafeAreaView, Text, TouchableOpacity, Image, ScrollView } from 'react-native';
import { useUserProfile } from '../context/UserProfileContext';
import { useCart } from '../context/CartContext';
import { apiUrl } from '../config/api';
import LoadingIndicator from '../components/LoadingIndicator';

const POLL_MS = 4000;
const formatVnd = value => `${Number(value || 0).toLocaleString('vi-VN')} đ`;
// QR images come only from the VietQR service the backend uses; anything else is not rendered.
const safeQr = url => (typeof url === 'string' && /^https:\/\/vietqr\.app\/img\?[^#\s]*$/.test(url) ? url : null);

const SePayScreen = ({ route, navigation }) => {
  const {
    amount,
    orderInfo,
    receiverName,
    receiverPhone,
    deliveryAddress,
    note,
    voucherId,
    cartItems: cartItemsParam,
  } = route.params || {};

  const { token } = useUserProfile();
  const { clearCart } = useCart();

  const [payment, setPayment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const finished = useRef(false);

  const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  useEffect(() => {
    const createPayment = async () => {
      try {
        const response = await fetch(apiUrl('/api/sepay/create-payment'), {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            amount,
            orderInfo,
            receiverName: receiverName || 'Khách đặt bàn',
            receiverPhone: receiverPhone || 'N/A',
            deliveryAddress: deliveryAddress || 'Tại cửa hàng',
            note,
            voucherId,
            cartItems: cartItemsParam,
            type: route.params?.reservationData ? 'reservation' : 'order',
          }),
        });
        const data = await response.json();
        if (!response.ok || !Number.isSafeInteger(data?.orderId) || !safeQr(data?.transfer?.qrUrl)) {
          throw new Error(data?.error || data?.message || 'Không tạo được mã thanh toán SePay');
        }
        setPayment(data);
      } catch (error) {
        setLoadError('Không thể tạo mã thanh toán SePay. Vui lòng thử lại sau.');
        Alert.alert('Lỗi thanh toán', error.message || 'Không thể tạo mã thanh toán.', [
          { text: 'Về Trang Chủ', onPress: () => navigation.navigate('MainTabs', { screen: 'Trang Chủ' }) },
          { text: 'Quay lại', onPress: () => navigation.goBack() },
        ]);
      } finally {
        setLoading(false);
      }
    };
    createPayment();
  }, []);

  const onPaid = useCallback(() => {
    const reservationData = route.params?.reservationData;
    if (reservationData) {
      Alert.alert('Thành công', 'Đặt cọc bàn thành công!', [
        {
          text: 'Quay lại Cửa hàng',
          onPress: () => navigation.navigate('MainTabs', { screen: 'Cửa Hàng', params: { reservationResult: reservationData } }),
        },
      ]);
    } else {
      clearCart();
      Alert.alert('Thành công', 'Thanh toán SePay thành công!', [
        {
          text: 'Xem đơn hàng',
          onPress: () => navigation.navigate('MainTabs', { screen: 'Đặt Hàng', params: { refresh: Date.now() } }),
        },
      ]);
    }
  }, [route.params, navigation, clearCart]);

  const checkStatus = useCallback(async (manual = false) => {
    if (!payment || finished.current) return;
    if (manual) setBusy(true);
    try {
      const response = await fetch(apiUrl(`/api/sepay/orders/${payment.orderId}`), { headers: authHeaders });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || 'Chưa thể kiểm tra thanh toán.');
      if (data.paymentStatus === 'paid') {
        finished.current = true;
        onPaid();
        return;
      }
      if (data.paymentStatus === 'failed' || data.orderStatusId !== 1) {
        finished.current = true;
        Alert.alert('Đơn đã hủy', 'Đơn đã hết hạn thanh toán hoặc đã bị hủy.', [{ text: 'Quay lại', onPress: () => navigation.goBack() }]);
        return;
      }
      if (safeQr(data.transfer?.qrUrl)) setPayment(data);
      if (manual) Alert.alert('Chưa nhận được tiền', 'Hệ thống sẽ tự cập nhật ngay khi SePay báo có giao dịch.');
    } catch (error) {
      if (manual) Alert.alert('Chưa thể kiểm tra', error.message);
    } finally {
      if (manual) setBusy(false);
    }
  }, [payment, token, onPaid, navigation]);

  useEffect(() => {
    if (!payment) return undefined;
    const timer = setInterval(() => checkStatus(false), POLL_MS);
    return () => clearInterval(timer);
  }, [payment, checkStatus]);

  const cancelPayment = () => {
    Alert.alert('Hủy thanh toán', 'Chỉ hủy khi bạn CHƯA chuyển khoản. Hủy đơn này?', [
      { text: 'Không' },
      {
        text: 'Hủy đơn',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            const response = await fetch(apiUrl(`/api/sepay/orders/${payment.orderId}/cancel`), { method: 'POST', headers: authHeaders, body: '{}' });
            const data = await response.json();
            if (!response.ok) throw new Error(data?.error || 'Không thể hủy đơn.');
            finished.current = true;
            navigation.goBack();
          } catch (error) {
            Alert.alert('Không thể hủy', error.message);
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  if (loading) {
    return <LoadingIndicator fullScreen label="Đang tạo mã thanh toán..." />;
  }

  const transfer = payment?.transfer;
  const qrUrl = safeQr(transfer?.qrUrl);
  if (!payment || !qrUrl) {
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.errorText}>{loadError || 'Không thể tạo mã thanh toán SePay.'}</Text>
        <TouchableOpacity style={styles.button} onPress={() => navigation.goBack()}>
          <Text style={styles.buttonText}>Quay lại</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const partlyPaid = payment.received > 0;
  const rows = [
    ['Ngân hàng', transfer.bank],
    ['Số tài khoản', transfer.accountNumber],
    ...(transfer.accountName ? [['Chủ tài khoản', transfer.accountName]] : []),
    [partlyPaid ? 'Còn thiếu' : 'Số tiền', formatVnd(transfer.amount)],
    ['Nội dung', transfer.content],
  ];

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Quét mã để chuyển khoản</Text>
        {partlyPaid && (
          <Text style={styles.warning}>Đã nhận {formatVnd(payment.received)}. Vui lòng chuyển thêm phần còn thiếu.</Text>
        )}
        <Image source={{ uri: qrUrl }} style={styles.qr} resizeMode="contain" accessibilityLabel="Mã QR chuyển khoản" />
        <View style={styles.card}>
          {rows.map(([label, value]) => (
            <View key={label} style={styles.row}>
              <Text style={styles.label}>{label}</Text>
              <Text style={[styles.value, label === 'Nội dung' && styles.code]} selectable>{value}</Text>
            </View>
          ))}
        </View>
        <Text style={styles.warning}>
          Giữ NGUYÊN nội dung chuyển khoản và số tiền. Đơn tự hủy sau {transfer.expiresInMinutes} phút nếu chưa nhận được tiền.
        </Text>
        <View style={styles.waiting}>
          <ActivityIndicator color="#D4AF37" />
          <Text style={styles.waitingText}>Đang chờ SePay xác nhận giao dịch...</Text>
        </View>
        <TouchableOpacity style={styles.button} disabled={busy} onPress={() => checkStatus(true)} accessibilityState={{ busy, disabled: busy }}>
          <Text style={styles.buttonText}>Tôi đã chuyển khoản</Text>
        </TouchableOpacity>
        {!partlyPaid && (
          <TouchableOpacity style={[styles.button, styles.secondary]} disabled={busy} onPress={cancelPayment}>
            <Text style={[styles.buttonText, styles.secondaryText]}>Hủy đơn</Text>
          </TouchableOpacity>
        )}
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A0A0A' },
  content: { padding: 20, alignItems: 'stretch' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0A0A0A' },
  title: { color: '#D4AF37', fontSize: 18, fontWeight: '700', textAlign: 'center', marginBottom: 12 },
  qr: { width: '100%', aspectRatio: 1, backgroundColor: '#FFF', borderRadius: 12 },
  card: { backgroundColor: '#1A1A1A', borderRadius: 12, padding: 14, marginTop: 16 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 },
  label: { color: '#999', fontSize: 14 },
  value: { color: '#FFF', fontSize: 14, fontWeight: '600', flexShrink: 1, textAlign: 'right', marginLeft: 12 },
  code: { color: '#D4AF37', letterSpacing: 0.5 },
  warning: { color: '#F5C26B', fontSize: 13, textAlign: 'center', marginTop: 12 },
  waiting: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', marginVertical: 16 },
  waitingText: { color: '#CCC', marginLeft: 8, fontSize: 13 },
  errorText: { color: '#FFF', textAlign: 'center', marginBottom: 16, fontSize: 15, paddingHorizontal: 20 },
  button: { backgroundColor: '#D4AF37', paddingVertical: 14, borderRadius: 10, alignItems: 'center', marginTop: 8 },
  buttonText: { color: '#1A1A1A', fontWeight: '700' },
  secondary: { backgroundColor: 'transparent', borderWidth: 1, borderColor: '#D4AF37' },
  secondaryText: { color: '#D4AF37' },
});

export default SePayScreen;
