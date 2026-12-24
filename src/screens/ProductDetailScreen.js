import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  ActivityIndicator,
  View,
  Text,
  StyleSheet,
  Image,
  TouchableOpacity,
  Dimensions,
  Animated,
  StatusBar,
  ScrollView,
  TextInput,
  Alert,
  Modal,
  Platform,
  TouchableWithoutFeedback,
  Keyboard,
  KeyboardAvoidingView,
} from 'react-native';
import { Ionicons, Feather } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useAppTheme } from '../theme/ThemeContext';
import { useCart } from '../context/CartContext';
import { useUserProfile } from '../context/UserProfileContext';
import { apiUrl } from '../config/api';
import { checkVoucher } from '../services/voucherService';
import { requiresPrepayment, prepaymentNotice } from '../services/orderRules';
import { fetchReviews, fetchMyReview, submitReview } from '../services/feedbackService';

const { width, height } = Dimensions.get('window');

// Illustrations only: shown labelled "Đánh giá mẫu" and never counted in the real average.
const SAMPLE_REVIEWS = [
  { id: 'r1', name: 'Minh Anh', avatar: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?q=80&w=120', rating: 5, comment: 'Vị rất thơm, hậu ngọt nhẹ, uống cực cuốn. Uống buổi sáng rất tỉnh táo.' },
  { id: 'r2', name: 'Hoàng Nam', avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?q=80&w=120', rating: 4, comment: 'Đóng gói đẹp, giao nhanh, chất lượng ổn định. Giá hơi cao một chút nhưng đáng thử.' },
  { id: 'r3', name: 'Thảo Vy', avatar: 'https://images.unsplash.com/photo-1438761681033-6461ffad8d80?q=80&w=120', rating: 3, comment: 'Mùi thơm ổn, vị vừa phải. Với mình thì hơi ngọt nên cho 3 sao.' },
  { id: 'r4', name: 'Quốc Bảo', avatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?q=80&w=120', rating: 2, comment: 'Lần này đá nhiều nên vị bị nhạt. Hy vọng quán cải thiện ở lần sau.' },
  { id: 'r5', name: 'Hà My', avatar: 'https://images.unsplash.com/photo-1487412720507-e7ab37603c6f?q=80&w=120', rating: 1, comment: 'Không hợp khẩu vị của mình, vị đắng hơn mong đợi.' },
  { id: 'r6', name: 'Đức Trí', avatar: 'https://images.unsplash.com/photo-1568602471122-7832951cc4c5?q=80&w=120', rating: 5, comment: 'Best seller xứng đáng! Hương vị cân bằng, uống lạnh rất ngon.' },
];

const ProductDetailScreen = ({ route, navigation }) => {
  const { isDarkMode, colors } = useAppTheme();
  const { addToCart } = useCart();
  const { profile, token } = useUserProfile();
  const accent = colors.accent || '#D4AF37';
  const ui = {
    surface: colors.background,
    card: isDarkMode ? 'rgba(255,255,255,0.04)' : '#F8FAFC',
    border: isDarkMode ? 'rgba(212,175,55,0.2)' : 'rgba(0,0,0,0.08)',
    text: colors.text,
    subText: colors.subText,
    dimText: isDarkMode ? '#CFCFCF' : '#4B5563',
    overlayBtn: isDarkMode ? 'rgba(10,10,10,0.5)' : 'rgba(255,255,255,0.85)',
    modalBg: isDarkMode ? '#111111' : '#FFFFFF',
    modalOverlay: isDarkMode ? 'rgba(0,0,0,0.78)' : 'rgba(0,0,0,0.48)',
    inputBg: isDarkMode ? 'rgba(255,255,255,0.03)' : '#F3F4F6',
  };

  // Lấy dữ liệu sản phẩm được truyền sang từ các trang trước
  // Nếu không có, dùng dữ liệu mẫu (phòng trường hợp lỗi)
  const item = route.params?.item || {
    name: 'Trà Xanh Espresso Marble',
    price: '40.500 đ',
    image: 'https://images.unsplash.com/photo-1514432324607-a2c522b4ae12?q=80&w=800',
    description: 'Sự kết hợp hoàn hảo giữa vị chát nhẹ của trà xanh matcha Nhật Bản thượng hạng và lớp espresso đậm đà quyến rũ, thêm chút béo ngậy của sữa tươi. Một tuyệt tác đánh thức mọi giác quan.',
  };
  const imageSource = typeof item.image === 'string' ? { uri: item.image } : item.image;

  const parsePrice = (value) => {
    if (typeof value === 'number') return value;
    const numeric = String(value || '')
      .replace(/đ/gi, '')
      .replace(/\./g, '')
      .replace(/,/g, '')
      .trim();
    return Number(numeric) || 0;
  };

  const [quantity, setQuantity] = useState(1);
  const [checkoutMode, setCheckoutMode] = useState(null);
  const [isOrdering, setIsOrdering] = useState(false);
  const orderingRef = useRef(false);
  const [voucherModalVisible, setVoucherModalVisible] = useState(false);
  const [voucherCode, setVoucherCode] = useState('');
  const [appliedVoucher, setAppliedVoucher] = useState(null); // { id, code, discount } confirmed by the server
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryAddressFocused, setDeliveryAddressFocused] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('cod');
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const foodId = Number(item.productId || item.id) || null;
  const [reviewData, setReviewData] = useState(null); // { average, total, reviews } from the server
  const [myStatus, setMyStatus] = useState(null); // { canReview, review }, signed-in users only
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [reviewsError, setReviewsError] = useState('');
  const [reviewText, setReviewText] = useState('');
  const [myRating, setMyRating] = useState(5);
  const [reviewSending, setReviewSending] = useState(false);
  const reviewSendingRef = useRef(false);
  const reviewEditedRef = useRef(false); // a reload must not overwrite what the user is typing
  const reviewRequestRef = useRef(0); // only the newest load may update the screen
  const slideUpAnim = useRef(new Animated.Value(50)).current;
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const mainScrollRef = useRef(null);
  const voucherScrollRef = useRef(null);
  const addressSectionYRef = useRef(0);
  const scrollYRef = useRef(0);
  const viewportHeightRef = useRef(height);
  const contentHeightRef = useRef(height);

  const mustPrepay = requiresPrepayment(quantity);

  // A discount computed for another quantity is no longer what the server will charge.
  useEffect(() => { setAppliedVoucher(null); }, [quantity]);
  useEffect(() => {
    if (mustPrepay && paymentMethod !== 'sepay') setPaymentMethod('sepay');
  }, [mustPrepay, paymentMethod]);

  const showMessage = (title, message) => {
    if (Platform.OS === 'web') window.alert(`${title}\n${message}`);
    else Alert.alert(title, message);
  };

  const handleApplyVoucher = async () => {
    if (!voucherCode.trim() || voucherLoading || orderingRef.current) return;
    setVoucherLoading(true);
    try {
      const voucher = await checkVoucher(voucherCode, parsePrice(item.price) * quantity);
      setAppliedVoucher(voucher);
      showMessage('Thành công!', `Đã áp dụng giảm ${voucher.discount.toLocaleString('vi-VN')} đ`);
    } catch (e) {
      setAppliedVoucher(null);
      showMessage('Không áp dụng được voucher', e.message);
    } finally {
      setVoucherLoading(false);
    }
  };

  // Hiệu ứng trượt lên và rõ dần cho phần nội dung
  useEffect(() => {
    Animated.parallel([
      Animated.timing(slideUpAnim, {
        toValue: 0,
        duration: 600,
        useNativeDriver: true,
      }),
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 800,
        useNativeDriver: true,
      }),
    ]).start();
  }, []);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, () => setIsKeyboardVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setIsKeyboardVisible(false));

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const increaseQuantity = () => setQuantity(prev => prev + 1);
  const decreaseQuantity = () => setQuantity(prev => (prev > 1 ? prev - 1 : 1));

  const handleAddressInputFocus = () => {
    setDeliveryAddressFocused(true);
    setTimeout(() => {
      voucherScrollRef.current?.scrollTo({
        y: Math.max(0, addressSectionYRef.current - 12),
        animated: true,
      });
    }, 180);
  };

  const renderStars = (rating, size = 14) => (
    <View style={styles.starRow}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Ionicons
          key={star}
          name={star <= rating ? 'star' : 'star-outline'}
          size={size}
          color={accent}
          style={{ marginRight: 3 }}
        />
      ))}
    </View>
  );

  // The screen can be reused for another product (navigate with new params), so nothing of the last one may stay.
  useEffect(() => {
    reviewEditedRef.current = false;
    setReviewData(null);
    setMyStatus(null);
    setReviewText('');
    setMyRating(5);
  }, [foodId]);

  const loadReviews = useCallback(async (signal) => {
    if (!foodId) return;
    const request = ++reviewRequestRef.current;
    const stale = () => signal?.aborted || request !== reviewRequestRef.current;
    setReviewsLoading(true);
    setReviewsError('');
    try {
      const list = await fetchReviews(foodId, { signal });
      if (stale()) return;
      setReviewData(list); // public reviews stay even if the private call below fails
      const mine = token ? await fetchMyReview(foodId, token, { signal }) : null;
      if (stale()) return;
      setMyStatus(mine);
      if (mine?.review && !reviewEditedRef.current) {
        setMyRating(mine.review.rating);
        setReviewText(mine.review.comment);
      }
    } catch (e) {
      if (!stale()) setReviewsError(e.message);
    } finally {
      if (!stale()) setReviewsLoading(false);
    }
  }, [foodId, token]);

  // Reload on every visit: coming back from a SePay payment can unlock the review form.
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    loadReviews(controller.signal);
    return () => controller.abort();
  }, [loadReviews]));

  const handleSubmitReview = async () => {
    if (reviewSendingRef.current) return;
    const comment = reviewText.trim();
    if (!comment) {
      showMessage('Thiếu nội dung', 'Vui lòng nhập nội dung đánh giá.');
      return;
    }
    reviewSendingRef.current = true;
    setReviewSending(true);
    try {
      await submitReview(foodId, token, { rating: myRating, comment });
      reviewEditedRef.current = false;
      showMessage('Thành công', 'Đánh giá của bạn đã được lưu.');
      await loadReviews();
    } catch (e) {
      showMessage('Chưa xác nhận được đánh giá', e.message);
    } finally {
      reviewSendingRef.current = false;
      setReviewSending(false);
    }
  };

  const renderReview = (review) => (
    <View key={review.id} style={[styles.reviewCard, { borderColor: ui.border, backgroundColor: ui.card }]}>
      <View style={styles.reviewTopRow}>
        <View style={styles.reviewUserRow}>
          {review.avatar ? (
            <Image source={{ uri: review.avatar }} style={[styles.reviewAvatar, { borderColor: isDarkMode ? 'rgba(212,175,55,0.4)' : 'rgba(0,0,0,0.12)' }]} />
          ) : <Ionicons name="person-circle" size={28} color={accent} style={{ marginRight: 8 }} />}
          <Text style={[styles.reviewName, { color: ui.text }]}>{review.name}</Text>
        </View>
        {renderStars(review.rating)}
      </View>
      <Text style={[styles.reviewComment, { color: ui.dimText }]}>{review.comment}</Text>
      <Text style={[styles.reviewMeta, { color: ui.subText }]}>{review.date || 'Đánh giá mẫu'}</Text>
    </View>
  );

  const handleBuyNow = () => {
    if (orderingRef.current) return;
    setCheckoutMode('buy');
    setPaymentMethod(requiresPrepayment(quantity) ? 'sepay' : 'cod');
    setVoucherModalVisible(true);
  };

  const handleAddToCart = () => {
    if (orderingRef.current) return;
    setCheckoutMode('cart');
    setVoucherModalVisible(true);
  };

  const calculateInvoice = () => {
    const subtotal = parsePrice(item.price) * quantity;
    // Same as the server: voucher discount on goods, then the delivery fee (free from 200.000 đ of goods).
    const discountAmount = checkoutMode === 'buy' ? (appliedVoucher?.discount || 0) : 0;
    const baseShippingFee = subtotal >= 200000 ? 0 : 15000;
    const finalTotal = Math.max(0, subtotal + baseShippingFee - discountAmount);

    return { subtotal, discountAmount, baseShippingFee, finalTotal };
  };

  const handleConfirmCheckout = () => {
    if (orderingRef.current) return;
    if (checkoutMode === 'buy' && !deliveryAddress.trim()) {
      if (Platform.OS === 'web') window.alert('Vui lòng nhập địa chỉ nhận hàng.');
      else Alert.alert('Thiếu địa chỉ', 'Vui lòng nhập địa chỉ nhận hàng.');
      return;
    }

    const invoice = calculateInvoice();
    const effectivePayment = mustPrepay ? 'sepay' : paymentMethod;
    const paymentLabel = effectivePayment === 'sepay' ? 'Thanh toán bằng SePay' : 'Thanh toán khi nhận hàng';
    const invoiceText = `Tạm tính: ${invoice.subtotal.toLocaleString('vi-VN')} đ\nGiảm giá voucher: -${invoice.discountAmount.toLocaleString('vi-VN')} đ\nPhí ship: ${invoice.baseShippingFee.toLocaleString('vi-VN')} đ\nTổng thanh toán: ${invoice.finalTotal.toLocaleString('vi-VN')} đ`;

    const proceedWithCheckout = async () => {
      if (orderingRef.current) return;

      if (checkoutMode === 'cart') {
        setVoucherModalVisible(false);
        const newCartItem = {
          id: item.id || `cart-${Date.now()}`,
          name: item.name,
          price: parsePrice(item.price),
          image: item.image,
          quantity,
        };
        addToCart(newCartItem);
        if (Platform.OS === 'web') window.alert(`Áp dụng ưu đãi thành công.\n\n${invoiceText}`);
        else Alert.alert('Đã thêm vào giỏ', `Áp dụng ưu đãi thành công.\n\n${invoiceText}`);
        
        navigation.navigate('Cart');
        return;
      }

      // TẠO ĐƠN HÀNG QUA API (COD)
      if (effectivePayment === 'sepay') {
        setVoucherModalVisible(false);
        navigation.push('SePayScreen', {
          amount: invoice.finalTotal,
          orderInfo: `Thanh toan don hang`,
          receiverName: profile?.name || 'Khach hang',
          receiverPhone: profile?.phone || '0000000000',
          deliveryAddress: deliveryAddress.trim(),
          note: '',
          voucherId: appliedVoucher?.id ?? null,
          cartItems: [{
            productId: item.id || item.productId,
            id: item.id || `item-${Date.now()}`,
            quantity: quantity,
            name: item.name,
            price: parsePrice(item.price),
          }],
        });
      } else {
        // COD: Gọi API tạo đơn hàng thực sự trong database
        orderingRef.current = true;
        setIsOrdering(true);
        try {
          const res = await fetch(apiUrl('/api/orders'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({
              paymentMethodId: 1,
              receiverName: profile?.name || 'Khách hàng',
              receiverPhone: profile?.phone || '0000000000',
              deliveryAddress: deliveryAddress.trim(),
              note: '',
              voucherId: appliedVoucher?.id ?? null,
              items: [{
                productId: item.id || item.productId,
                id: item.id,
                quantity: quantity,
                name: item.name,
                price: parsePrice(item.price),
              }],
            }),
          });

          const data = await res.json();
          if (!res.ok) {
            throw new Error(data?.error || 'Không thể tạo đơn hàng');
          }

          setVoucherModalVisible(false);
          loadReviews();
          const paymentLabel = 'Thanh toán khi nhận hàng';
          if (Platform.OS === 'web') window.alert(`Đặt hàng thành công!\nMã đơn: ${data.orderCode}\nTổng: ${(data.totalAmount || invoice.finalTotal).toLocaleString('vi-VN')} đ`);
          else Alert.alert('🎉 Đặt hàng thành công!', `Mã đơn: ${data.orderCode}\nTổng thanh toán: ${(data.totalAmount || invoice.finalTotal).toLocaleString('vi-VN')} đ\n\nShipper sẽ liên hệ bạn sớm nhất!`, [
            {
              text: 'Xem đơn hàng',
              onPress: () => {
                navigation.navigate('MainTabs', {
                  screen: 'Đặt Hàng',
                  params: { refresh: Date.now() },
                });
              },
            },
          ]);
        } catch (error) {
          console.error('Buy Now COD error:', error);
          if (Platform.OS === 'web') window.alert(`Lỗi: ${error.message}`);
          else Alert.alert('Lỗi', error.message || 'Không thể tạo đơn hàng. Vui lòng thử lại.');
        } finally {
          orderingRef.current = false;
          setIsOrdering(false);
        }
      }
    };

    if (Platform.OS === 'web') {
      const confirmMsg = `${item.name} x${quantity}\nHình thức thanh toán: ${paymentLabel}\n\n${invoiceText}\n\nBạn có muốn tiếp tục?`;
      if (window.confirm(confirmMsg)) {
        proceedWithCheckout();
      }
    } else {
      Alert.alert(
        checkoutMode === 'buy' ? 'Xác nhận mua ngay' : 'Xác nhận thêm vào giỏ',
        `${item.name} x${quantity}\nHình thức thanh toán: ${paymentLabel}\n\n${invoiceText}`,
        [
          { text: 'Huỷ', style: 'cancel' },
          { text: 'Xác nhận', onPress: proceedWithCheckout },
        ]
      );
    }
  };

  return (
      <View style={[styles.container, { backgroundColor: colors.background }]}> 
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} translucent backgroundColor="transparent" />

      {/* ẢNH SẢN PHẨM TRÀN VIỀN */}
      <View style={styles.imageContainer} pointerEvents="none">
        <Image source={imageSource} style={styles.productImage} />
        {/* Lớp gradient đen từ dưới lên để hòa trộn mượt mà với nền */}
        <View style={[styles.gradientOverlay, { backgroundColor: isDarkMode ? 'rgba(10,10,10,0.6)' : 'rgba(255,255,255,0.18)' }]} />
      </View>

      {/* HEADER NÚT BACK (Nổi trên ảnh) */}
      <View style={styles.header} pointerEvents="box-none">
        <TouchableOpacity style={[styles.iconButton, { backgroundColor: ui.overlayBtn, borderColor: isDarkMode ? 'rgba(212, 175, 55, 0.3)' : 'rgba(0,0,0,0.12)' }]} onPress={() => navigation.goBack()}>
          <Ionicons name="chevron-back" size={28} color={accent} />
        </TouchableOpacity>
        <TouchableOpacity style={[styles.iconButton, { backgroundColor: ui.overlayBtn, borderColor: isDarkMode ? 'rgba(212, 175, 55, 0.3)' : 'rgba(0,0,0,0.12)' }]}>
          <Ionicons name="heart-outline" size={26} color={accent} />
        </TouchableOpacity>
      </View>

      {/* NỘI DUNG CHI TIẾT SẢN PHẨM */}
      <ScrollView 
        ref={mainScrollRef}
        contentContainerStyle={styles.scrollContent} 
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        keyboardDismissMode="on-drag"
        nestedScrollEnabled
        decelerationRate="normal"
        scrollEventThrottle={16}
        onScroll={(event) => {
          scrollYRef.current = event.nativeEvent.contentOffset.y;
        }}
        onLayout={(event) => {
          viewportHeightRef.current = event.nativeEvent.layout.height;
        }}
        onContentSizeChange={(_, contentHeight) => {
          contentHeightRef.current = contentHeight;
        }}
      >
        <Animated.View 
          style={[styles.detailsContainer, { backgroundColor: ui.surface, borderColor: ui.border, opacity: fadeAnim, transform: [{ translateY: slideUpAnim }] }]}
        >
          {/* Tên và Giá */}
          <View style={styles.titleRow}>
            <Text style={[styles.productName, { color: ui.text }]}>{item.name}</Text>
          </View>
          <Text style={[styles.productPrice, { color: accent }]}>
            {typeof item.price === 'number' ? `${item.price.toLocaleString('vi-VN')} đ` : item.price}
          </Text>

          {/* Đường kẻ ngang trang trí */}
          <View style={[styles.divider, { backgroundColor: ui.border }]} />

          {/* Mô tả */}
          {!voucherModalVisible ? (
            <>
              <Text style={[styles.sectionTitle, { color: accent }]}>Mô tả hương vị</Text>
              <View style={styles.descriptionScroll}>
                <Text style={[styles.descriptionText, { color: ui.subText }]}> 
                  {item.description || 'Hương vị tuyệt hảo được pha chế từ những nguyên liệu thượng hạng nhất, mang đến cho bạn trải nghiệm xa xỉ đích thực.'}
                </Text>
              </View>
            </>
          ) : null}

          {/* Chỉnh số lượng */}
          <View style={[styles.quantitySection, { backgroundColor: ui.card, borderColor: ui.border }]}>
            <Text style={[styles.quantityLabel, { color: ui.text }]}>Số lượng:</Text>
            <View style={styles.quantityControl}>
              <TouchableOpacity style={[styles.qtyBtn, { backgroundColor: isDarkMode ? 'rgba(212, 175, 55, 0.1)' : 'rgba(212,175,55,0.12)', borderColor: isDarkMode ? 'rgba(212, 175, 55, 0.5)' : 'rgba(0,0,0,0.15)' }]} onPress={decreaseQuantity}>
                <Feather name="minus" size={20} color={accent} />
              </TouchableOpacity>
              <Text style={[styles.qtyText, { color: ui.text }]}>{quantity}</Text>
              <TouchableOpacity style={[styles.qtyBtn, { backgroundColor: isDarkMode ? 'rgba(212, 175, 55, 0.1)' : 'rgba(212,175,55,0.12)', borderColor: isDarkMode ? 'rgba(212, 175, 55, 0.5)' : 'rgba(0,0,0,0.15)' }]} onPress={increaseQuantity}>
                <Feather name="plus" size={20} color={accent} />
              </TouchableOpacity>
            </View>
          </View>
          {mustPrepay ? (
            <Text style={[styles.addressHint, { color: accent, marginTop: 10 }]}>
              {prepaymentNotice(quantity)}
            </Text>
          ) : null}

          <View style={styles.reviewSection}>
            <Text style={[styles.sectionTitle, { color: accent }]}>Đánh giá từ khách hàng</Text>
            {reviewData?.total ? (
              <View style={[styles.reviewUserRow, { marginBottom: 10 }]}>
                {renderStars(Math.round(reviewData.average))}
                <Text style={[styles.reviewName, { color: ui.text }]}>
                  {reviewData.average.toLocaleString('vi-VN')}/5 · {reviewData.total} đánh giá
                </Text>
              </View>
            ) : null}
            {reviewsLoading && !reviewData ? <ActivityIndicator color={accent} accessibilityLabel="Đang tải đánh giá" /> : null}
            {reviewsError ? (
              <View style={[styles.lockedReviewBox, { backgroundColor: ui.card }]}>
                <Text style={[styles.lockedReviewText, { color: ui.subText }]}>{reviewsError}</Text>
                <TouchableOpacity onPress={() => loadReviews()} disabled={reviewsLoading} accessibilityRole="button">
                  <Text style={[styles.retryText, { color: accent }]}>Thử lại</Text>
                </TouchableOpacity>
              </View>
            ) : null}
            {reviewData && !reviewData.total ? (
              <Text style={[styles.addressHint, { color: ui.subText }]}>Chưa có đánh giá nào cho món này.</Text>
            ) : null}
            {reviewData?.reviews.map(renderReview)}

            {!token ? (
              <View style={[styles.lockedReviewBox, { backgroundColor: ui.card }]}>
                <Text style={[styles.lockedReviewText, { color: ui.subText }]}>Đăng nhập để viết đánh giá.</Text>
              </View>
            ) : myStatus?.canReview ? (
              <View style={[styles.writeReviewBox, { borderColor: ui.border, backgroundColor: ui.card }]}>
                <Text style={[styles.writeTitle, { color: ui.text }]}>{myStatus.review ? 'Sửa đánh giá của bạn' : 'Viết đánh giá của bạn'}</Text>
                <Text style={[styles.addressHint, { color: ui.subText }]}>Đánh giá hiển thị công khai kèm tên gọi của bạn.</Text>
                <View style={styles.ratingPickRow}>
                  {[1, 2, 3, 4, 5].map((star) => (
                    <TouchableOpacity
                      key={star}
                      onPress={() => { reviewEditedRef.current = true; setMyRating(star); }}
                      disabled={reviewSending}
                      accessibilityRole="button"
                      accessibilityLabel={`${star} sao`}
                      accessibilityState={{ selected: star === myRating }}
                    >
                      <Ionicons
                        name={star <= myRating ? 'star' : 'star-outline'}
                        size={22}
                        color={accent}
                        style={{ marginRight: 6 }}
                      />
                    </TouchableOpacity>
                  ))}
                </View>
                <TextInput
                  style={[styles.reviewInput, { color: ui.text, borderColor: ui.border, backgroundColor: ui.inputBg }]}
                  value={reviewText}
                  onChangeText={(text) => { reviewEditedRef.current = true; setReviewText(text); }}
                  placeholder="Nhập đánh giá của bạn..."
                  placeholderTextColor={ui.subText}
                  editable={!reviewSending}
                  maxLength={500}
                  multiline
                />
                <TouchableOpacity
                  style={[styles.sendReviewBtn, { backgroundColor: accent }, reviewSending && { opacity: 0.7 }]}
                  onPress={handleSubmitReview}
                  disabled={reviewSending}
                  accessibilityState={{ busy: reviewSending, disabled: reviewSending }}
                >
                  {reviewSending
                    ? <ActivityIndicator color={styles.sendReviewText.color} accessibilityLabel="Đang gửi đánh giá" />
                    : <Text style={styles.sendReviewText}>Gửi đánh giá</Text>}
                </TouchableOpacity>
              </View>
            ) : myStatus ? (
              <View style={[styles.lockedReviewBox, { backgroundColor: ui.card }]}>
                <Text style={[styles.lockedReviewText, { color: ui.subText }]}>Bạn cần mua món này (đơn chưa hủy, đơn SePay đã thanh toán) trước khi được viết đánh giá.</Text>
              </View>
            ) : null}

            <Text style={[styles.sectionTitle, styles.sampleTitle, { color: accent }]}>Đánh giá mẫu</Text>
            <Text style={[styles.addressHint, { color: ui.subText }]}>Nội dung minh họa, không tính vào điểm trung bình.</Text>
            {SAMPLE_REVIEWS.map(renderReview)}
          </View>
        </Animated.View>
      </ScrollView>

      {/* BOTTOM ACTION BAR (Cố định ở dưới cùng) */}
      <Animated.View style={[styles.bottomBar, { backgroundColor: isDarkMode ? 'rgba(10, 10, 10, 0.95)' : '#FFFFFF', borderTopColor: ui.border, opacity: fadeAnim }]}> 
        <TouchableOpacity style={[styles.addToCartBtn, { borderColor: accent, backgroundColor: isDarkMode ? 'rgba(212, 175, 55, 0.05)' : 'rgba(212,175,55,0.12)' }]} onPress={handleAddToCart} disabled={isOrdering}>
          <Text style={[styles.addToCartText, { color: accent }]}>THÊM VÀO GIỎ</Text>
        </TouchableOpacity>
        
        <TouchableOpacity style={[styles.buyNowBtn, { backgroundColor: accent }]} onPress={handleBuyNow} disabled={isOrdering}>
          <Text style={styles.buyNowText}>MUA NGAY</Text>
        </TouchableOpacity>
      </Animated.View>

      <Modal
        visible={voucherModalVisible}
        transparent={true}
        animationType="slide"
        presentationStyle="overFullScreen"
        statusBarTranslucent
        onRequestClose={() => { if (!orderingRef.current) setVoucherModalVisible(false); }}
      >
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={undefined}
          keyboardVerticalOffset={0}
        >
          <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
            <View style={[styles.voucherModalOverlay, { backgroundColor: ui.modalBg }]}> 
              <View pointerEvents="none" style={styles.voucherPreviewArea}>
                <Image source={imageSource} style={styles.voucherPreviewImage} />
                <View
                  style={[
                    styles.voucherPreviewGradient,
                    { backgroundColor: isDarkMode ? 'rgba(10,10,10,0.55)' : 'rgba(255,255,255,0.18)' },
                  ]}
                />
              </View>
              <View
                pointerEvents="none"
                style={[
                  styles.voucherBackdropTop,
                  { backgroundColor: 'transparent' },
                ]}
              />
              <View
                pointerEvents="none"
                style={[
                  styles.voucherBackdropBottom,
                  { backgroundColor: ui.modalBg },
                ]}
              />
              <View style={[styles.voucherModalCard, isKeyboardVisible && styles.voucherModalCardKeyboard, { backgroundColor: ui.modalBg, borderColor: ui.border }]}> 
                <ScrollView
                  pointerEvents={isOrdering ? 'none' : 'auto'}
                  ref={voucherScrollRef}
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
                  contentContainerStyle={[
                    styles.voucherScrollContent,
                    isKeyboardVisible && styles.voucherScrollContentKeyboard,
                  ]}
                >
            <Text style={[styles.voucherModalTitle, { color: ui.text }]}>Chọn ưu đãi áp dụng</Text>

            <Text style={[styles.voucherGroupTitle, { color: accent }]}>Voucher giảm giá</Text>
            {checkoutMode === 'buy' ? (
              <>
                <View style={styles.voucherCodeRow}>
                  <TextInput
                    style={[styles.voucherOption, styles.voucherCodeInput, { borderColor: ui.border, backgroundColor: ui.card, color: ui.text }]}
                    placeholder="Nhập mã voucher"
                    placeholderTextColor={ui.subText}
                    autoCapitalize="characters"
                    value={voucherCode}
                    onChangeText={(text) => { setVoucherCode(text); setAppliedVoucher(null); }}
                    editable={!voucherLoading && !isOrdering}
                    accessibilityLabel="Mã voucher"
                  />
                  <TouchableOpacity
                    style={[styles.voucherCodeButton, { backgroundColor: accent }, (voucherLoading || isOrdering) && { opacity: 0.7 }]}
                    onPress={handleApplyVoucher}
                    disabled={voucherLoading || isOrdering}
                    accessibilityRole="button"
                    accessibilityState={{ busy: voucherLoading, disabled: voucherLoading || isOrdering }}
                  >
                    {voucherLoading ? <ActivityIndicator color={styles.voucherApplyText.color} /> : <Text style={styles.voucherApplyText}>Áp dụng</Text>}
                  </TouchableOpacity>
                </View>
                {appliedVoucher && (
                  <Text style={[styles.addressHint, { color: '#2ECC71' }]}>
                    Mã {appliedVoucher.code}: giảm {appliedVoucher.discount.toLocaleString('vi-VN')} đ
                  </Text>
                )}
              </>
            ) : (
              <Text style={[styles.addressHint, { color: ui.subText }]}>Nhập mã voucher ở bước thanh toán giỏ hàng.</Text>
            )}

            {checkoutMode === 'buy' ? (
              <>
                <View onLayout={(event) => { addressSectionYRef.current = event.nativeEvent.layout.y; }}>
                  <Text style={[styles.voucherGroupTitle, { color: accent }]}>Địa chỉ nhận hàng</Text>
                  <Text style={[styles.addressHint, { color: ui.subText }]}>Nhập đầy đủ số nhà, tên đường, phường/xã, quận/huyện, tỉnh/thành phố</Text>
                  <TextInput
                    editable={!isOrdering}
                    value={deliveryAddress}
                    onChangeText={setDeliveryAddress}
                    onFocus={handleAddressInputFocus}
                    onBlur={() => setDeliveryAddressFocused(false)}
                    placeholder="Ví dụ: 12 Thái Hà, Trung Liệt, Đống Đa, Hà Nội"
                    placeholderTextColor={ui.subText}
                    style={[
                      styles.addressInput,
                      {
                        color: ui.text,
                        borderColor: deliveryAddressFocused ? accent : ui.border,
                        backgroundColor: deliveryAddressFocused ? (isDarkMode ? 'rgba(212,175,55,0.08)' : 'rgba(212,175,55,0.08)') : ui.inputBg,
                      },
                    ]}
                    multiline
                  />
                </View>

                <Text style={[styles.voucherGroupTitle, { color: accent }]}>Hình thức thanh toán</Text>
                {mustPrepay ? (
                  <Text style={[styles.addressHint, { color: accent }]}>
                    {prepaymentNotice(quantity)}
                  </Text>
                ) : null}
                <View style={styles.paymentMethodRow}>
                  <TouchableOpacity
                    style={[
                      styles.paymentMethodBtn,
                      { borderColor: ui.border, backgroundColor: ui.card },
                      mustPrepay && { opacity: 0.45 },
                      paymentMethod === 'cod' && [styles.paymentMethodBtnActive, { borderColor: accent, backgroundColor: isDarkMode ? 'rgba(212,175,55,0.12)' : 'rgba(212,175,55,0.2)' }],
                    ]}
                    disabled={mustPrepay}
                    onPress={() => { if (!mustPrepay) setPaymentMethod('cod'); }}
                    accessibilityState={{ disabled: mustPrepay, selected: paymentMethod === 'cod' }}
                  >
                    <Text style={[styles.paymentMethodText, { color: ui.subText }, paymentMethod === 'cod' && [styles.paymentMethodTextActive, { color: accent }]]}>
                      Thanh toán khi nhận hàng
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.paymentMethodBtn, { borderColor: ui.border, backgroundColor: ui.card }, paymentMethod === 'sepay' && [styles.paymentMethodBtnActive, { borderColor: accent, backgroundColor: isDarkMode ? 'rgba(212,175,55,0.12)' : 'rgba(212,175,55,0.2)' }]]}
                    onPress={() => setPaymentMethod('sepay')}
                    accessibilityState={{ selected: paymentMethod === 'sepay' }}
                  >
                    <Text style={[styles.paymentMethodText, { color: ui.subText }, paymentMethod === 'sepay' && [styles.paymentMethodTextActive, { color: accent }]]}>
                      SePay
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : null}

            <View style={styles.voucherActionRow}>
              <TouchableOpacity style={[styles.voucherCancelBtn, { borderColor: ui.border, backgroundColor: ui.card }]} onPress={() => setVoucherModalVisible(false)} disabled={isOrdering}>
                <Text style={[styles.voucherCancelText, { color: ui.text }]}>Đóng</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.voucherApplyBtn, { backgroundColor: accent }, isOrdering && { opacity: 0.7 }]}
                onPress={handleConfirmCheckout}
                disabled={isOrdering}
                accessibilityLabel="Áp dụng ưu đãi và xác nhận"
                accessibilityState={{ busy: isOrdering, disabled: isOrdering }}
              >
                {isOrdering ? (
                  <ActivityIndicator color={styles.voucherApplyText.color} accessibilityLabel="Đang tạo đơn hàng" />
                ) : <Text style={styles.voucherApplyText}>Áp dụng & xác nhận</Text>}
              </TouchableOpacity>
            </View>
                </ScrollView>
              </View>
            </View>
          </TouchableWithoutFeedback>
        </KeyboardAvoidingView>
      </Modal>

      </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0A0A0A',
  },
  imageContainer: {
    width: width,
    height: height * 0.55, // Chiếm 55% màn hình
    position: 'absolute',
    top: 0,
  },
  productImage: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  gradientOverlay: {
    position: 'absolute',
    bottom: 0,
    width: '100%',
    height: 150,
    // Hiệu ứng gradient mờ dần (mô phỏng bằng màu rgba tối dần)
    backgroundColor: 'rgba(10,10,10,0.6)', 
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 50,
    position: 'absolute',
    top: 0,
    width: '100%',
    zIndex: 10,
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(10, 10, 10, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.3)',
    // Blur effect bằng shadow
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.5,
    shadowRadius: 5,
  },
  scrollContent: {
    paddingTop: height * 0.45, // Bắt đầu nội dung từ nửa dưới ảnh
    paddingBottom: 120, // Chừa chỗ cho Bottom Bar
  },
  detailsContainer: {
    backgroundColor: '#0A0A0A',
    borderTopLeftRadius: 40,
    borderTopRightRadius: 40,
    paddingHorizontal: 25,
    paddingTop: 35,
    minHeight: height * 0.6,
    // Tạo viền sáng mờ ở đỉnh khối
    borderTopWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.2)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -10 },
    shadowOpacity: 0.8,
    shadowRadius: 20,
    elevation: 20,
  },
  titleRow: {
    marginBottom: 10,
  },
  productName: {
    fontSize: 28,
    fontWeight: '800',
    color: '#FFF',
    letterSpacing: 0.5,
    lineHeight: 36,
  },
  productPrice: {
    fontSize: 22,
    fontWeight: 'bold',
    color: '#D4AF37', // Vàng Gold
    marginBottom: 25,
    textShadowColor: 'rgba(212, 175, 55, 0.4)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 8,
  },
  divider: {
    height: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    marginBottom: 25,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: '#D4AF37',
    marginBottom: 10,
  },
  descriptionText: {
    fontSize: 15,
    color: '#A9A9A9',
    lineHeight: 24,
  },
  descriptionScroll: {
    maxHeight: 160,
    marginBottom: 35,
    paddingRight: 4,
  },
  quantitySection: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    paddingHorizontal: 20,
    paddingVertical: 15,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.15)',
  },
  quantityLabel: {
    fontSize: 16,
    color: '#FFF',
    fontWeight: '600',
  },
  quantityControl: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  qtyBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(212, 175, 55, 0.1)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.5)',
  },
  qtyText: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#FFF',
    marginHorizontal: 20,
    width: 25,
    textAlign: 'center',
  },
  reviewSection: {
    marginTop: 24,
  },
  reviewCard: {
    borderWidth: 1,
    borderColor: 'rgba(212,175,55,0.18)',
    borderRadius: 14,
    padding: 12,
    marginBottom: 10,
    backgroundColor: 'rgba(255,255,255,0.03)',
  },
  reviewTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  reviewUserRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  reviewAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    marginRight: 8,
    borderWidth: 1,
    borderColor: 'rgba(212,175,55,0.4)',
  },
  reviewName: {
    color: '#FFF',
    fontWeight: '700',
  },
  reviewComment: {
    color: '#CFCFCF',
    lineHeight: 20,
    fontSize: 13,
  },
  reviewMeta: {
    fontSize: 11,
    marginTop: 6,
  },
  retryText: {
    fontWeight: '700',
    marginTop: 6,
  },
  sampleTitle: {
    marginTop: 20,
  },
  starRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  writeReviewBox: {
    marginTop: 10,
    borderWidth: 1,
    borderColor: 'rgba(212,175,55,0.22)',
    borderRadius: 14,
    padding: 12,
    backgroundColor: 'rgba(255,255,255,0.03)',
  },
  writeTitle: {
    color: '#FFF',
    fontWeight: '700',
    marginBottom: 8,
  },
  ratingPickRow: {
    flexDirection: 'row',
    marginBottom: 10,
  },
  reviewInput: {
    minHeight: 90,
    color: '#FFF',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 10,
    padding: 10,
    textAlignVertical: 'top',
    marginBottom: 10,
  },
  sendReviewBtn: {
    backgroundColor: '#D4AF37',
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: 'center',
  },
  sendReviewText: {
    color: '#1A1A1A',
    fontWeight: '800',
  },
  lockedReviewBox: {
    marginTop: 10,
    borderRadius: 10,
    padding: 10,
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
  lockedReviewText: {
    color: '#B8B8B8',
    fontSize: 13,
  },
  // --- BOTTOM BAR ---
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 15,
    paddingBottom: 35,
    backgroundColor: 'rgba(10, 10, 10, 0.95)',
    borderTopWidth: 1,
    borderTopColor: 'rgba(212, 175, 55, 0.2)',
  },
  addToCartBtn: {
    flex: 1,
    height: 55,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: '#D4AF37',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 15,
    backgroundColor: 'rgba(212, 175, 55, 0.05)',
  },
  addToCartText: {
    color: '#D4AF37',
    fontSize: 15,
    fontWeight: 'bold',
    letterSpacing: 1,
  },
  buyNowBtn: {
    flex: 1,
    height: 55,
    borderRadius: 15,
    backgroundColor: '#D4AF37',
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#D4AF37',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.5,
    shadowRadius: 10,
    elevation: 8,
  },
  buyNowText: {
    color: '#1A1A1A',
    fontSize: 15,
    fontWeight: 'bold',
    letterSpacing: 1,
  },
  voucherModalOverlay: {
    flex: 1,
    backgroundColor: 'transparent',
    justifyContent: 'flex-end',
  },
  voucherPreviewArea: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: height * 0.55,
    overflow: 'hidden',
  },
  voucherPreviewImage: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  voucherPreviewGradient: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 150,
  },
  voucherBackdropTop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: height * 0.48,
  },
  voucherBackdropBottom: {
    position: 'absolute',
    top: height * 0.48,
    left: 0,
    right: 0,
    bottom: 0,
  },
  voucherModalCard: {
    backgroundColor: '#111111',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    padding: 16,
    borderTopWidth: 1,
    borderColor: 'rgba(212,175,55,0.3)',
    maxHeight: '80%',
    overflow: 'hidden',
    elevation: 16,
  },
  voucherModalCardKeyboard: {
    maxHeight: '62%',
  },
  voucherScrollContent: {
    paddingBottom: 8,
  },
  voucherScrollContentKeyboard: {
    paddingBottom: 220,
  },
  voucherModalTitle: {
    color: '#FFF',
    fontSize: 17,
    fontWeight: '800',
    marginBottom: 12,
  },
  voucherGroupTitle: {
    color: '#D4AF37',
    fontWeight: '700',
    marginTop: 8,
    marginBottom: 6,
  },
  voucherOption: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 10,
    padding: 10,
    marginBottom: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  voucherOptionSelected: {
    borderColor: '#D4AF37',
    backgroundColor: 'rgba(212,175,55,0.1)',
  },
  voucherOptionText: {
    color: '#EFEFEF',
    flex: 1,
    marginRight: 10,
    fontSize: 13,
  },
  addressHint: {
    fontSize: 12,
    marginBottom: 8,
    lineHeight: 18,
  },
  addressInput: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 10,
    color: '#FFF',
    minHeight: 54,
    marginBottom: 8,
    textAlignVertical: 'top',
  },
  paymentMethodRow: {
    flexDirection: 'row',
    marginBottom: 8,
  },
  paymentMethodBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
    marginRight: 8,
    alignItems: 'center',
  },
  paymentMethodBtnActive: {
    borderColor: '#D4AF37',
    backgroundColor: 'rgba(212,175,55,0.12)',
  },
  paymentMethodText: {
    color: '#E5E7EB',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  paymentMethodTextActive: {
    color: '#D4AF37',
  },
  voucherActionRow: {
    flexDirection: 'row',
    marginTop: 8,
  },
  voucherCancelBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#666',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginRight: 8,
  },
  voucherCancelText: {
    color: '#DDD',
    fontWeight: '700',
  },
  voucherApplyBtn: {
    flex: 1.6,
    backgroundColor: '#D4AF37',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  voucherApplyText: {
    color: '#1A1A1A',
    fontWeight: '800',
  },
  voucherCodeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  voucherCodeInput: {
    flex: 1,
    fontSize: 14,
  },
  voucherCodeButton: {
    borderRadius: 10,
    paddingHorizontal: 16,
    minHeight: 42,
    justifyContent: 'center',
    alignItems: 'center',
  },
});

export default ProductDetailScreen;
