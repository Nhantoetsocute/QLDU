import BackgroundImage from '../components/BackgroundImage';
import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  StatusBar,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import LoadingIndicator from '../components/LoadingIndicator';
import { useAppTheme } from '../theme/ThemeContext';
import { fetchVouchers } from '../services/voucherService';

const ORANGE_COLOR = '#E57905';

const OffersScreen = () => {
  const [vouchers, setVouchers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const { isDarkMode, colors } = useAppTheme();
  const accent = colors.accent || ORANGE_COLOR;

  // Reload on every visit so a used-up voucher disappears.
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    fetchVouchers({ signal })
      .then((list) => { if (!signal.aborted) setVouchers(list); })
      .catch((e) => {
        if (signal.aborted) return;
        setVouchers([]); // never leave an outdated list next to a failed refresh
        setError(e.message);
      })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [retry]));

  const ui = {
    screenBg: colors.background,
    overlay: isDarkMode ? 'rgba(0,0,0,0.88)' : 'rgba(255,255,255,0.45)',
    headerBorder: isDarkMode ? 'rgba(212,175,55,0.15)' : 'rgba(184,134,11,0.2)',
    title: colors.text,
    sectionTitle: colors.text,
    cardBg: isDarkMode ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.82)',
    cardBorder: isDarkMode ? 'rgba(212,175,55,0.15)' : 'rgba(184,134,11,0.2)',
    thumbBg: isDarkMode ? 'rgba(212,175,55,0.15)' : 'rgba(184,134,11,0.12)',
    discount: accent,
    voucherTitle: colors.text,
    voucherExpiry: colors.subText,
    emptyText: colors.subText,
  };

  const renderVoucher = ({ item }) => (
    <View style={[styles.voucherCard, { backgroundColor: ui.cardBg, borderColor: ui.cardBorder }]}>
      {/* Bên trái: mức giảm */}
      <View style={[styles.thumbnailContainer, { backgroundColor: ui.thumbBg }]}>
        <Text style={[styles.discountTextBig, { color: ui.discount }]} numberOfLines={1} adjustsFontSizeToFit>{item.label}</Text>
      </View>

      {/* Bên phải: Thông tin phiếu */}
      <View style={styles.voucherInfo}>
        <Text selectable style={[styles.voucherCode, { color: accent }]}>{item.code}</Text>
        <Text style={[styles.voucherTitle, { color: ui.voucherTitle }]}>{item.title}</Text>
        <Text style={[styles.voucherExpiry, { color: ui.voucherExpiry }]}>{item.expiry}</Text>
      </View>
    </View>
  );

  const emptyState = loading ? (
    <LoadingIndicator label="Đang tải ưu đãi..." />
  ) : error ? (
    <View>
      <Text style={[styles.emptyText, { color: ui.emptyText }]}>{error}</Text>
      <TouchableOpacity style={styles.retryButton} onPress={() => setRetry((n) => n + 1)} accessibilityRole="button">
        <Text style={[styles.retryText, { color: accent }]}>Thử lại</Text>
      </TouchableOpacity>
    </View>
  ) : (
    <Text style={[styles.emptyText, { color: ui.emptyText }]}>Hiện chưa có ưu đãi nào.</Text>
  );

  return (
    <View style={[styles.container, { backgroundColor: ui.screenBg }]}>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} translucent backgroundColor="transparent" />
      <BackgroundImage
        source={{ uri: 'https://images.unsplash.com/photo-1509042239860-f550ce710b93?q=80&w=800' }} 
        style={styles.bg}
      >
        <View style={[styles.overlay, { backgroundColor: ui.overlay }]} />
        
        <SafeAreaView style={{ flex: 1 }}>
          {/* HEADER */}
          <View style={[styles.header, { borderBottomColor: ui.headerBorder }]}>
            <Text style={[styles.headerTitle, { color: ui.title }]}>Ưu đãi độc quyền</Text>
          </View>

          {/* SẴN SÀNG SỬ DỤNG */}
          <View style={styles.sectionHeader}>
            <Text style={[styles.sectionTitle, { color: ui.sectionTitle }]}>Sẵn sàng sử dụng</Text>
            <Text style={[styles.sectionHint, { color: ui.voucherExpiry }]}>Nhập mã ở bước thanh toán để được giảm giá.</Text>
          </View>

          {/* DANH SÁCH VOUCHER */}
          <FlatList
            data={vouchers}
            keyExtractor={(item) => item.id}
            renderItem={renderVoucher}
            contentContainerStyle={styles.listPadding}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={emptyState}
          />
        </SafeAreaView>
      </BackgroundImage>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  bg: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFill },
  
  header: { 
    flexDirection: 'row', 
    justifyContent: 'space-between', 
    alignItems: 'center', 
    padding: 20, 
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight + 10 : 10,
    borderBottomWidth: 1,
  },
  headerTitle: { fontSize: 24, fontWeight: '800', letterSpacing: 1 },
  sectionHeader: {
    paddingHorizontal: 20,
    marginTop: 20,
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  sectionHint: { fontSize: 12, marginTop: 4 },

  listPadding: { paddingHorizontal: 20, paddingBottom: 100 },
  voucherCard: { 
    flexDirection: 'row', 
    borderRadius: 16, 
    padding: 12,
    marginBottom: 15,
    borderWidth: 1, 
    elevation: 5,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
  },
  thumbnailContainer: {
    width: 60,
    height: 60,
    borderRadius: 12,
    marginRight: 15,
    justifyContent: 'center',
    alignItems: 'center',
  },
  discountTextBig: {
    fontSize: 18,
    fontWeight: '900',
    textAlign: 'center',
    alignSelf: 'stretch',
    paddingHorizontal: 4,
  },
  voucherInfo: {
    flex: 1,
    justifyContent: 'center',
  },
  voucherCode: { fontSize: 16, fontWeight: '800', letterSpacing: 1, marginBottom: 2 },
  voucherTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    marginBottom: 4,
    lineHeight: 18,
  },
  voucherExpiry: {
    fontSize: 11,
    fontWeight: '600',
  },
  emptyText: { textAlign: 'center', marginTop: 50, fontStyle: 'italic' },
  retryButton: { alignSelf: 'center', padding: 12 },
  retryText: { fontWeight: '700' },
});

export default OffersScreen;
