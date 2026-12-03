import { Stack } from 'expo-router';
export default function DuesLayout() {
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      {/* Card-direct (Paystack-funded) payment resolver — see app/dues/paystack. */}
      <Stack.Screen name="paystack/[estateId]/[reference]" />
    </Stack>
  );
}
