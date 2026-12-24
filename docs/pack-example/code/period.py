import math

def period(length_m: float, g: float = 9.81) -> float:
    """Small-angle period of a simple pendulum."""
    return 2 * math.pi * math.sqrt(length_m / g)

if __name__ == "__main__":
    for L in (0.25, 0.5, 1.0, 2.0):
        print(f"L={L:.2f} m  ->  T={period(L):.3f} s")
