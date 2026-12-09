import { router, Stack } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { ExpensesScreen } from '@/screens/expenses-screen';

export default function ExpensesRoute() {
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          title: 'Expenses',
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <ExpensesScreen />
    </>
  );
}
